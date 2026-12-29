"""Run the web on a host without a persistent disk (Render free): the DB lives in a private Hugging Face dataset.

    python -m fco_meta.cloud pull-db   # 데이터셋의 DB를 data/로 받는다 (GitHub Actions 매일 수집의 첫 단계, 맥에서 최신본 받기)
    python -m fco_meta.cloud push-db   # 매일 수집 뒤: DB를 데이터셋에 올리고 Render에 재배포를 요청
    python -m fco_meta.cloud serve     # 서버에서 (Render 시작 명령): 데이터셋의 DB를 받아 웹을 연다
    python -m fco_meta.cloud rollback-db  # 올린 DB가 잘못됐을 때: 직전 DB(백업)로 되돌리고 Render에 재배포를 요청

맥 .env: HF_TOKEN(쓰기 권한), 선택으로 HF_DATA_REPO(기본 <계정>/fclm-data), RENDER_DEPLOY_HOOK(Render의 Deploy Hook 주소).
서버 환경 변수: HF_DATA_REPO, HF_TOKEN(쓰기 권한 — 답변 기록을 logs/에 올림), OPENROUTER_API_KEY, OPENGATEWAY_API_KEY, ADMIN_KEY(/admin 비밀번호). 포트는 PORT(Render가 넣어 줌).
"""

from __future__ import annotations

import argparse
import logging
import os
import sqlite3
import subprocess
import sys
import tempfile
from collections.abc import Iterable
from datetime import datetime
from pathlib import Path
from typing import Any

from .config import load_env

DB = Path("data/fco_meta.sqlite")
DB_NAME = "fco_meta.sqlite"  # 데이터셋 안 파일 이름
DB_PREV = "fco_meta.prev.sqlite"  # 올리기 직전의 DB (기록을 합쳐 지우므로 되돌릴 곳은 이것뿐)
SHOP_FILES = ("shop_products.json", "shop_probabilities.json")
_log = logging.getLogger(__name__)


def data_repo(api: Any) -> str:
    return os.environ.get("HF_DATA_REPO") or f"{api.whoami()['name']}/fclm-data"


def snapshot(db: Path, dest: Path) -> None:
    """A consistent copy of the DB even if another process is writing to it."""
    src, out = sqlite3.connect(f"file:{db}?mode=ro", uri=True), sqlite3.connect(dest)
    with out:
        src.backup(out)
    src.close()
    out.close()


def push_db(api: Any, post: Any, db: Path = DB, *, filename: str = DB_NAME, redeploy: bool = True) -> None:
    repo = data_repo(api)
    api.create_repo(repo, repo_type="dataset", private=True, exist_ok=True)  # 랭커 데이터는 비공개
    if filename == DB_NAME and api.file_exists(repo, DB_NAME, repo_type="dataset"):  # 운영 DB만 백업 복사
        _copy(api, repo, DB_NAME, DB_PREV, "DB backup before upload")
    with tempfile.TemporaryDirectory() as tmp:
        copy = Path(tmp) / filename
        snapshot(db, copy)
        api.upload_file(path_or_fileobj=str(copy), path_in_repo=filename, repo_id=repo, repo_type="dataset",
                        commit_message=f"DB {filename} {datetime.now():%Y-%m-%d %H:%M}")  # fmt: skip
    api.super_squash_history(repo, repo_type="dataset")  # 매일 쌓이지 않게 최신 파일만 남긴다
    print(f"DB를 올렸습니다: {repo}/{filename} (비공개)")
    if redeploy and filename == DB_NAME:
        _redeploy(post)


def rollback_db(api: Any, post: Any) -> None:
    """Put the backup (the DB before the last upload) back as the DB and redeploy."""
    repo = data_repo(api)
    if not api.file_exists(repo, DB_PREV, repo_type="dataset"):
        raise SystemExit("되돌릴 백업이 없습니다 (DB를 한 번 더 올린 뒤부터 생깁니다).")
    _copy(api, repo, DB_PREV, DB_NAME, "DB rollback to the previous upload")
    api.super_squash_history(repo, repo_type="dataset")
    print(f"직전 DB로 되돌렸습니다: {repo}")
    _redeploy(post)


def _copy(api: Any, repo: str, src: str, dest: str, message: str) -> None:
    from huggingface_hub import CommitOperationCopy

    api.create_commit(repo, operations=[CommitOperationCopy(src_path_in_repo=src, path_in_repo=dest)], repo_type="dataset",
                      commit_message=message)  # fmt: skip


def _redeploy(post: Any) -> None:
    if hook := os.environ.get("RENDER_DEPLOY_HOOK"):
        post(hook).raise_for_status()  # 다시 켜질 때 새 DB를 받는다
        print("Render에 재배포를 요청했습니다 (몇 분 걸림)")


def pull_db(repo: str, filename: str = DB_NAME) -> str:
    """Download the dataset's DB to data/<filename> (replacing a local one); returns its path."""
    from huggingface_hub import hf_hub_download

    return hf_hub_download(repo, filename, repo_type="dataset", local_dir=str(DB.parent))


def pull_shop_files(repo: str, data_dir: Path = DB.parent) -> list[str]:
    """Download persisted shop JSON files from Hugging Face dataset into `data_dir` (non-fatal if absent)."""
    try:
        from huggingface_hub import HfApi, hf_hub_download
    except ImportError:
        return []

    token = os.environ.get("HF_TOKEN") or None
    downloaded: list[str] = []
    try:
        api = HfApi(token=token)
        for fname in SHOP_FILES:
            try:
                if not api.file_exists(repo, fname, repo_type="dataset"):
                    continue
                data_dir.mkdir(parents=True, exist_ok=True)
                hf_hub_download(repo, fname, repo_type="dataset", local_dir=str(data_dir), token=token)
                downloaded.append(fname)
            except Exception as exc:
                _log.warning("상점 파일 내려받기 건너뜀 (%s): %s", fname, exc)
    except Exception as exc:
        _log.warning("상점 파일 데이터셋 조회 건너뜀: %s", exc)
    return downloaded


def push_shop_files(paths: Iterable[Path], *, repo: str | None = None, token: str | None = None) -> dict[str, Any]:
    """Upload updated shop JSON files to the private Hugging Face dataset without triggering a redeploy."""
    resolved_token = token or os.environ.get("HF_TOKEN")
    resolved_repo = repo or os.environ.get("HF_DATA_REPO")
    if not resolved_token or not resolved_repo:
        return {"uploaded": [], "skipped": "HF_TOKEN or HF_DATA_REPO not set"}
    existing = [Path(p) for p in paths if Path(p).exists()]
    if not existing:
        return {"uploaded": [], "skipped": "no_files"}
    try:
        from huggingface_hub import CommitOperationAdd, HfApi

        api = HfApi(token=resolved_token)
        api.create_repo(resolved_repo, repo_type="dataset", private=True, exist_ok=True)
        ops = [CommitOperationAdd(path_in_repo=p.name, path_or_fileobj=str(p)) for p in existing]
        api.create_commit(
            resolved_repo,
            operations=ops,
            repo_type="dataset",
            commit_message=f"Shop data {datetime.now():%Y-%m-%d %H:%M}",
        )
        return {"uploaded": [p.name for p in existing]}
    except Exception as exc:
        _log.warning("상점 파일 업로드 실패: %s", exc)
        return {"uploaded": [], "error": str(exc)}


def serve(port: int) -> int:
    from .web.__main__ import main as web

    # 받기는 따로 프로세스에서, xet 없이: xet 다운로더는 DB 크기만큼 메모리를 써서(369MB DB → 442MB) Render 무료(512MB)
    # 에서 켜지다 꺼지기를 반복했다. 보통 HTTP 다운로드는 170MB 안팎이고, 따로 돌리면 끝날 때 모두 반납된다.
    repo = os.environ["HF_DATA_REPO"]
    subprocess.run(
        [sys.executable, "-c", f"from fco_meta.cloud import pull_db, pull_shop_files; pull_db({repo!r}); pull_shop_files({repo!r})"],
        check=True, env={**os.environ, "HF_HUB_DISABLE_XET": "1"},
    )  # fmt: skip
    return web(["--db", str(DB), "--host", "0.0.0.0", "--port", str(port), "--log-to-dataset", repo])


def main(argv: list[str] | None = None) -> int:
    load_env()
    parser = argparse.ArgumentParser(prog="python -m fco_meta.cloud")
    parser.add_argument("command", choices=["pull-db", "push-db", "rollback-db", "pull-shop", "push-shop", "serve"])
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", 8000)))
    parser.add_argument(
        "--name",
        default=DB_NAME,
        help="데이터셋 안 DB 파일명 (기본 fco_meta.sqlite, 실험용은 fco_meta.exp.sqlite 등)",
    )
    parser.add_argument("--no-redeploy", action="store_true", help="업로드 후 Render 재배포를 요청하지 않음")
    parser.add_argument("--redeploy", action="store_true", help="push-shop 업로드 성공 후 Render 재배포 요청")
    parser.add_argument("--catalog-only", action="store_true", help="push-shop 시 shop_products.json만 업로드 (확률표 보호)")
    args = parser.parse_args(argv)
    try:
        from huggingface_hub import HfApi
    except ImportError:
        print('필요한 패키지: pip install -e ".[cloud]"', file=sys.stderr)
        return 2
    if args.command == "serve":
        return serve(args.port)
    if not os.environ.get("HF_TOKEN"):
        print(".env에 HF_TOKEN(쓰기 권한 토큰)이 필요합니다: https://huggingface.co/settings/tokens", file=sys.stderr)
        return 2
    if args.command == "pull-db":
        print(f"DB를 받았습니다: {pull_db(data_repo(HfApi()), filename=args.name)}")
        return 0
    if args.command == "pull-shop":
        print(f"상점 파일을 받았습니다: {pull_shop_files(data_repo(HfApi()))}")
        return 0
    if args.command == "push-shop":
        files = [DB.parent / SHOP_FILES[0]] if args.catalog_only else [DB.parent / name for name in SHOP_FILES]
        res = push_shop_files(
            files,
            repo=os.environ.get("HF_DATA_REPO") or data_repo(HfApi()),
        )
        print(f"상점 파일 업로드 결과: {res}")
        if res.get("error") or not res.get("uploaded"):
            print(f"상점 파일 업로드 실패/건너뜀: {res.get('error') or res.get('skipped') or res}", file=sys.stderr)
            return 1
        if args.redeploy:
            import httpx

            _redeploy(httpx.post)
        return 0
    import httpx

    if args.command == "rollback-db":
        rollback_db(HfApi(), httpx.post)
    else:
        push_db(HfApi(), httpx.post, filename=args.name, redeploy=not args.no_redeploy)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
