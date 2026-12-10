"""Ranker snapshot → ouid → recent matches of the ranking's mode (공식경기 50, 감독모드 52) → squad."""

from __future__ import annotations

import logging
import sqlite3
import threading
from collections import Counter
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from ..openapi import (
    MATCH_TYPES,
    BudgetExceededError,
    DataNotReadyError,
    MaintenanceError,
    NexonOpenApiClient,
    NotFoundError,
    OpenApiError,
    RateLimitError,
)
from ..storage import latest_unfiltered_snapshot, unfiltered_coverage
from .formation import FormationTable, signature
from .store import PipelineStore

log = logging.getLogger(__name__)

# Open API는 매시 정각에 2시간 전까지의 경기를 반영한다 → 스냅샷 직후에는 마지막 경기가 아직 없을 수 있음
API_DATA_LAG = timedelta(hours=2)


def match_id_time(match_id: str) -> datetime | None:
    """Creation time embedded in a matchId (ObjectId-style: first 4 bytes = Unix seconds).

    Observed to be 1–21 minutes *before* `matchDate` (it is created when the match starts), so it
    is only used one way: an id time at/after the snapshot means the match ended after it too.
    """
    try:
        return datetime.fromtimestamp(int(match_id[:8], 16), timezone.utc) if len(match_id) == 24 else None
    except ValueError:
        return None


MAX_LIST_PAGES = 5  # 경기 목록을 이어 받는 최대 쪽수 (쪽당 API 1회, list_limit 10이면 50경기)

STOP_HINTS = {
    "budget": "이 DB에 기록된 오늘 호출 예산 소진 — 다음 날 같은 명령으로 이어서 수집",
    "rate_limit": (
        "넥슨 API가 재시도 후에도 호출량 초과(429)를 돌려줌 — 오늘 키의 일일 한도(1,000회)가 이미 소진됐을 수 있음."
        " 같은 키를 다른 PC·서버에서도 쓰고 있다면 그 사용량은 여기 기록되지 않음. 한도가 초기화된 뒤 다시 실행"
    ),
    "maintenance": "넥슨 API 점검 중 — 점검이 끝난 뒤 다시 실행",
}

STOP_EXCEPTIONS: tuple[tuple[type[Exception], str], ...] = (
    (BudgetExceededError, "budget"),
    (MaintenanceError, "maintenance"),
    (RateLimitError, "rate_limit"),
)


class _StopRun(Exception):
    """Internal signal to stop sibling worker threads once a fatal stop condition occurred."""


def _stop_reason(exc: BaseException) -> str | None:
    for exc_type, reason in STOP_EXCEPTIONS:
        if isinstance(exc, exc_type):
            return reason
    return None


def _clone_error(exc: Exception) -> Exception:
    if isinstance(exc, OpenApiError):
        return type(exc)(exc.status, exc.code, exc.message, exc.path)
    if isinstance(exc, BudgetExceededError):
        return BudgetExceededError(str(exc))
    if isinstance(exc, _StopRun):
        return _StopRun()
    return exc


@dataclass(frozen=True)
class SquadTarget:
    data_as_of: str  # ranker_snapshot.data_as_of (KST, ISO 8601)
    mode: str
    rank: int
    nickname: str
    formation: str | None

    @property
    def as_of_utc(self) -> datetime:
        return datetime.fromisoformat(self.data_as_of).astimezone(timezone.utc)


@dataclass
class SquadRunResult:
    run_id: int
    targets: int
    statuses: Counter[str] = field(default_factory=Counter)
    cached: int = 0
    api_calls: int = 0
    stopped: str | None = None  # budget | maintenance | rate_limit

    def summary(self) -> dict[str, object]:
        return {
            "targets": self.targets,
            "cached": self.cached,
            "statuses": dict(self.statuses),
            "api_calls": self.api_calls,
            "stopped": self.stopped,
        }


def select_targets(
    conn: sqlite3.Connection,
    team_color_id: int,
    formation: str | None,
    mode: str = "1vs1",
    data_as_of: str | None = None,
) -> list[SquadTarget]:
    """Rankers of the latest (or given) snapshot who belong to `team_color_id` and play `formation`."""
    where = "m.team_color_id = ? AND s.mode = ?"
    args: list[object] = [team_color_id, mode]
    if formation:
        where += " AND s.formation = ?"
        args.append(formation)
    if data_as_of is None:
        row = conn.execute(
            f"SELECT MAX(s.data_as_of) FROM ranker_snapshot s JOIN ranker_team_color m USING (data_as_of, mode, rank)"
            f" WHERE {where}",
            args,
        ).fetchone()
        data_as_of = row[0]
        if data_as_of is None:
            return []
    rows = conn.execute(
        f"SELECT s.data_as_of, s.mode, s.rank, s.nickname, s.formation"
        f" FROM ranker_snapshot s JOIN ranker_team_color m USING (data_as_of, mode, rank)"
        f" WHERE {where} AND s.data_as_of = ? ORDER BY s.rank",
        [*args, data_as_of],
    ).fetchall()
    return [SquadTarget(*r) for r in rows]


def select_top_targets(
    conn: sqlite3.Connection, top: int, mode: str = "1vs1", data_as_of: str | None = None
) -> list[SquadTarget]:
    """Rankers 1..`top` of the latest (or given) snapshot that an unfiltered crawl covered."""
    if data_as_of is None:
        latest = latest_unfiltered_snapshot(conn, mode)
        if latest is None:
            return []
        data_as_of = latest[0]
    limit = min(top, unfiltered_coverage(conn, data_as_of, mode))
    rows = conn.execute(
        "SELECT data_as_of, mode, rank, nickname, formation FROM ranker_snapshot"
        " WHERE data_as_of = ? AND mode = ? AND rank <= ? ORDER BY rank",
        (data_as_of, mode, limit),
    ).fetchall()
    return [SquadTarget(*r) for r in rows]


class SquadCollector:
    """Collect squads for ranking snapshot rows.

    For each ranker: nickname → ouid (cached) → `user/match` (newest first, cached per snapshot)
    → `match-detail` (cached by matchId) until the most recent match played before the snapshot
    time is found. That match is the base squad (`match_order` 0). With `extra_matches` > 0 the
    next older matches are also stored, but only accepted when their inferred formation equals
    the snapshot formation (or their starting positions equal the base squad's).
    """

    def __init__(
        self,
        api: NexonOpenApiClient,
        store: PipelineStore,
        *,
        table: FormationTable | None = None,
        extra_matches: int = 0,
        list_limit: int = 10,
        max_details: int = 5,
        retry_failed: bool = False,
        now: datetime | None = None,
        workers: int = 1,
    ):
        self.api = api
        self.store = store
        budget = getattr(api, "budget", None)
        if getattr(budget, "_conn", None) is store.conn and hasattr(budget, "lock"):
            store.lock = budget.lock
        self.table = table or FormationTable()
        self.extra_matches = extra_matches
        self.list_limit = list_limit
        self.max_details = max_details
        self.retry_failed = retry_failed
        self.now = now
        self.workers = max(1, workers)
        self._match_lock = threading.Lock()
        self._inflight_matches: dict[str, tuple[threading.Event, list[Exception | None]]] = {}
        self._stop_event: threading.Event | None = None

    def run(self, targets: list[SquadTarget], params: dict[str, object] | None = None) -> SquadRunResult:
        run_id = self.store.start_run(params or {})
        result = SquadRunResult(run_id, len(targets))
        calls_before = self.api.budget.used_this_run
        self._warn_if_too_fresh(targets)

        pending: list[SquadTarget] = []
        for t in targets:
            done = self.store.squad_status(t.data_as_of, t.mode, t.rank)
            if done == "ok" or (done in ("nickname_not_found", "no_match_before_snapshot") and not self.retry_failed):
                result.cached += 1
                result.statuses[done] += 1
            else:
                pending.append(t)

        def record(t: SquadTarget, status: str, ouid: str | None, detail: str | None) -> None:
            self.store.save_squad_status(t.data_as_of, t.mode, t.rank, ouid, status, detail)
            result.statuses[status] += 1
            log.info("rank %d: %s %s", t.rank, status, detail or "")

        if self.workers == 1 or len(pending) <= 1:
            for t in pending:
                try:
                    status, ouid, detail = self.collect_one(t, run_id)
                except (BudgetExceededError, MaintenanceError, RateLimitError) as exc:
                    result.stopped = _stop_reason(exc)
                    log.warning("stopping: %s", exc)
                    break
                except DataNotReadyError as exc:
                    status, ouid, detail = "data_not_ready", None, str(exc)
                except OpenApiError as exc:
                    status, ouid, detail = "error", None, str(exc)
                record(t, status, ouid, detail)
        else:
            result.stopped = self._run_parallel(pending, run_id, record)

        result.api_calls = self.api.budget.used_this_run - calls_before
        run_status = f"stopped_{result.stopped}" if result.stopped else "ok"
        self.store.finish_run(run_id, result.api_calls, run_status, result.summary())
        return result

    def _run_parallel(
        self,
        pending: list[SquadTarget],
        run_id: int,
        record,
    ) -> str | None:
        stop_event = threading.Event()
        self._stop_event = stop_event
        stopped: str | None = None

        def worker(t: SquadTarget) -> tuple[str, str | None, str | None]:
            if stop_event.is_set():
                raise _StopRun()
            try:
                return self.collect_one(t, run_id)
            except (BudgetExceededError, MaintenanceError, RateLimitError):
                stop_event.set()
                raise
            except DataNotReadyError as exc:
                return "data_not_ready", None, str(exc)
            except OpenApiError as exc:
                return "error", None, str(exc)

        try:
            idx = 0
            in_flight: dict[Future[tuple[str, str | None, str | None]], SquadTarget] = {}
            with ThreadPoolExecutor(max_workers=self.workers, thread_name_prefix="squad") as pool:
                while idx < len(pending) or in_flight:
                    limit = 0 if stopped is not None else (
                        1 if self.api.budget.remaining() < self.workers * 6 else self.workers
                    )
                    while idx < len(pending) and len(in_flight) < limit:
                        t = pending[idx]
                        idx += 1
                        in_flight[pool.submit(worker, t)] = t
                    if not in_flight:
                        break
                    done, _ = wait(in_flight, return_when=FIRST_COMPLETED)
                    for fut in done:
                        t = in_flight.pop(fut)
                        try:
                            status, ouid, detail = fut.result()
                        except _StopRun:
                            continue
                        except (BudgetExceededError, MaintenanceError, RateLimitError) as exc:
                            if stopped is None:
                                stopped = _stop_reason(exc)
                                log.warning("stopping: %s", exc)
                            stop_event.set()
                            continue
                        record(t, status, ouid, detail)
        except BaseException:
            stop_event.set()
            raise
        finally:
            self._stop_event = None
        return stopped

    def _check_stopped(self) -> None:
        if self._stop_event is not None and self._stop_event.is_set():
            raise _StopRun()

    def resolve_ouid(self, nickname: str) -> str | None:
        cached = self.store.cached_lookup(nickname)
        if cached is not None and (cached["status"] == "ok" or not self.retry_failed):
            return cached["ouid"]
        self._check_stopped()
        try:
            ouid = self.api.get_ouid(nickname)
        except NotFoundError as exc:
            self.store.save_lookup(nickname, None, "not_found", exc.code)
            return None
        self.store.save_lookup(nickname, ouid, "ok")
        return ouid

    def collect_one(self, t: SquadTarget, run_id: int | None = None) -> tuple[str, str | None, str | None]:
        ouid = self.resolve_ouid(t.nickname)
        if ouid is None:
            return "nickname_not_found", None, None

        as_of = t.as_of_utc
        # 반영 지연 이후에 받은 목록만 스냅샷 이전 경기를 모두 담고 있다고 본다
        complete_after = as_of + API_DATA_LAG
        matchtype = MATCH_TYPES[t.mode]
        match_ids = self.store.cached_match_list(ouid, matchtype, fetched_after=complete_after)
        provisional = False
        if match_ids is None:
            self._check_stopped()
            provisional = self._now() < complete_after
            try:
                match_ids = self.api.user_matches(ouid, matchtype, limit=self.list_limit)
            except NotFoundError:
                # ouid가 바뀌었을 수 있음 → 다음 실행에서 닉네임부터 다시 조회
                self.store.forget_lookup(t.nickname)
                raise
            self.store.save_match_list(ouid, matchtype, match_ids, fetched_at=self._now())

        # 목록이 꽉 찼는데 가장 오래된 경기도 스냅샷 이후에 시작했다 → 스냅샷 이전 경기는 다음 페이지에 있다
        # ponytail: MAX_LIST_PAGES쪽까지만 (스냅샷 뒤 그보다 많이 뛴 랭커는 여전히 no_match_before_snapshot). 모자라면 상수를 올린다
        full = len(match_ids) >= self.list_limit
        for _ in range(MAX_LIST_PAGES - 1):
            oldest = match_id_time(match_ids[-1]) if full else None
            if oldest is None or oldest < as_of:
                break
            self._check_stopped()
            page = self.api.user_matches(ouid, matchtype, offset=len(match_ids), limit=self.list_limit)
            new = [m for m in page if m not in match_ids]  # 그 사이 새 경기가 생기면 앞 페이지와 겹친다
            if not new:
                break
            match_ids = match_ids + new
            self.store.save_match_list(ouid, matchtype, match_ids, fetched_at=self._now())
            full = len(page) == self.list_limit

        chosen: list[tuple[int, str, str, str | None, bool, bool]] = []
        base_sig = None
        new_details = 0
        skipped_after = 0
        for match_id in match_ids:
            if len(chosen) > self.extra_matches:
                break
            started = match_id_time(match_id)
            if started is not None and started >= as_of:
                # 매치 id의 시각(경기 시작 무렵)이 이미 스냅샷 이후 → 상세를 받지 않고 건너뜀
                skipped_after += 1
                continue
            available, fetched = self._ensure_match(match_id, new_details < self.max_details)
            if not available:
                break
            if fetched:
                new_details += 1
            played = self.store.match_date(match_id)
            if played is None or played >= as_of:
                skipped_after += 1
                continue
            players = self.store.players(match_id, ouid)
            if not players:  # 상대가 먼저 나가 내 기록이 없는 경기
                continue
            positions = [p.sp_position for p in players]
            inferred = self.table.infer(positions)
            formation_match = inferred is not None and inferred == t.formation
            if not chosen:
                base_sig = signature(positions)
                accepted = True
            else:
                accepted = formation_match or signature(positions) == base_sig
            chosen.append((len(chosen), ouid, match_id, inferred, formation_match, accepted))

        if not chosen:
            detail = f"{len(match_ids)} matches listed, {skipped_after} after snapshot"
            return "no_match_before_snapshot", ouid, detail
        self.store.save_squad(t.data_as_of, t.mode, t.rank, chosen, run_id)
        base = chosen[0]
        # provisional: 스냅샷 직전 경기가 아직 API에 없을 수 있음 → 다음 실행에서 경기 목록부터 다시 확인
        return ("provisional" if provisional else "ok"), ouid, f"base {base[2]} ({base[3]})"

    def _ensure_match(self, match_id: str, can_fetch: bool) -> tuple[bool, bool]:
        if self.store.has_match(match_id):
            return True, False
        self._check_stopped()
        with self._match_lock:
            entry = self._inflight_matches.get(match_id)
            if entry is None:
                if not can_fetch:
                    return False, False
                event = threading.Event()
                err: list[Exception | None] = [None]
                self._inflight_matches[match_id] = (event, err)
                owner = True
            else:
                event, err = entry
                owner = False
        if not owner:
            event.wait()
            if err[0] is not None:
                raise _clone_error(err[0])
            return self.store.has_match(match_id), False
        try:
            if self.store.has_match(match_id):
                return True, False
            self._check_stopped()
            self.store.save_match(self.api.match_detail(match_id))
            return True, True
        except Exception as exc:
            err[0] = exc
            raise
        finally:
            with self._match_lock:
                self._inflight_matches.pop(match_id, None)
            event.set()

    def _now(self) -> datetime:
        return self.now or datetime.now(timezone.utc)

    def _warn_if_too_fresh(self, targets: list[SquadTarget]) -> None:
        if not targets:
            return
        now = self._now()
        as_of = targets[0].as_of_utc
        if now - as_of < API_DATA_LAG:
            log.warning(
                "snapshot %s is less than %s old: Open API may not have the rankers' latest matches yet"
                " (squads are saved as provisional and re-checked on the next run)",
                targets[0].data_as_of,
                API_DATA_LAG,
            )
