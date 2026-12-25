"""Claude backend with a fake client (no network): tool round → answer, append-only history, refusal."""

from types import SimpleNamespace as NS

import pytest

from test_analytics import db  # noqa: F401
from test_chatbot import toolbox  # noqa: F401

from fco_meta.chatbot.llm import REFUSED, RESET, ClaudeChat, ToolCall


def message(*blocks, stop="end_turn"):
    return NS(content=list(blocks), stop_reason=stop, model="claude-sonnet-5-5")


def text(t):
    return NS(type="text", text=t)


def thinking():
    return NS(type="thinking", thinking="")


def tool_use(name, args, id="t1"):
    return NS(type="tool_use", name=name, input=args, id=id)


class Stream:
    def __init__(self, msg):
        self.msg = msg
        self.text_stream = [b.text for b in msg.content if b.type == "text"]

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def get_final_message(self):
        return self.msg


class FakeClient:
    def __init__(self, replies):
        self.replies, self.requests = list(replies), []
        self.beta = NS(messages=NS(stream=self.stream))

    def with_options(self, **_):
        return self

    def stream(self, **kwargs):
        self.requests.append({**kwargs, "messages": list(kwargs["messages"])})
        return Stream(self.replies.pop(0))


def test_tool_round_then_answer_keeps_history_append_only(toolbox):  # noqa: F811
    asked = message(thinking(), text("찾아볼게요"), tool_use("recommend_players", {"team_color": "아스널", "role": "DM"}), stop="tool_use")
    client = FakeClient([asked, message(thinking(), text("아스널 볼란치는 볼란치R입니다."))])
    chat = ClaudeChat(client, toolbox)
    events = list(_events(chat.ask_stream("아스널 볼란치 추천")))
    assert any(isinstance(e, ToolCall) and e.name == "recommend_players" for e in events) and RESET in events
    first, second = client.requests
    assert first["tool_choice"] == {"type": "auto"} and first["fallbacks"] == "default"
    # 두 번째 요청: 첫 응답(생각 블록 포함)을 그대로 붙이고, 도구 결과를 한 user 메시지로
    assert second["messages"][1]["content"] is asked.content
    assert second["messages"][2]["content"][0]["type"] == "tool_result" and second["messages"][2]["content"][0]["tool_use_id"] == "t1"
    assert chat.history == [("아스널 볼란치 추천", "아스널 볼란치는 볼란치R입니다.")]

    # 다음 질문은 앞 질문·답 글만 보낸다 (도구 결과·생각 블록 없이)
    client.replies.append(message(text("네")))
    chat.ask("고마워")
    assert client.requests[-1]["messages"] == [
        {"role": "user", "content": "아스널 볼란치 추천"}, {"role": "assistant", "content": "아스널 볼란치는 볼란치R입니다."},
        {"role": "user", "content": "고마워"},
    ]  # fmt: skip


def test_squad_maker_keeps_progress_and_waits_for_the_users_choice(toolbox, monkeypatch):
    import json

    from fco_meta.web.app import _relay

    monkeypatch.setattr(toolbox, "squad_maker", True, raising=False)
    ask = "아스널 볼란치 추천"
    progress = "후보를 찾아볼게요."
    question = "어느 쪽을 선호하세요?"
    client = FakeClient([
        message(text(progress), tool_use("recommend_players", {"team_color": "아스널", "role": "DM"}), stop="tool_use"),
        message(text(question)),
        message(text("볼란치R을 추천해요.")),
    ])
    chat = ClaudeChat(client, toolbox)
    events = [json.loads(line) for line in _relay(chat.ask_stream(ask), False)]
    assert [(e["type"], e.get("text")) for e in events if e["type"] in {"delta", "reset", "bubble_end", "tool"}] == [
        ("delta", progress), ("bubble_end", None), ("tool", None), ("delta", question),
    ]
    assert chat.history == [(ask, question)]
    assert [json.loads(line)["type"] for line in _relay(chat.ask_stream("수비형"), False)] == ["delta"]
    assert client.requests[-1]["messages"][-2]["content"] == question


@pytest.mark.parametrize("opening", ["", "두 특성을 함께 쓸 수 있는 팀을 찾아볼게요."])
def test_squad_maker_only_shows_opening_before_tools_and_final_answer(opening):
    import json

    from fco_meta.chatbot.llm import BUBBLE_END, ToolResult, Turn
    from fco_meta.web.app import _relay

    def stream():
        if opening:
            yield opening
            yield BUBBLE_END
        yield ToolCall("recommend_players", {})
        yield ToolResult("recommend_players", True, "", {"players": []})
        yield "다른 후보를 찾아볼게요."
        yield BUBBLE_END
        yield ToolCall("search_players", {})
        yield ToolResult("search_players", False, "", {"error": "unavailable"})
        yield ToolCall("get_player_detail", {})
        yield "확인했어요."
        return Turn("확인했어요.")

    events = [json.loads(line) for line in _relay(stream(), False, squad_maker_tools=NS(turn_updates=[]))]
    opening_events = ["delta", "bubble_end"] if opening else []
    assert [e["type"] for e in events] == [*opening_events, "tool", "tool", "tool", "delta"]
    assert events[-1]["text"] == "확인했어요."


def test_refusal_is_answered_with_a_notice(toolbox):  # noqa: F811
    chat = ClaudeChat(FakeClient([message(stop="refusal")]), toolbox)
    assert chat.ask("x").text == REFUSED


def _events(gen):
    while True:
        try:
            yield next(gen)
        except StopIteration:
            return


class FakeHttp:
    """OpenAI-compatible /chat/completions."""

    def __init__(self, replies):
        self.replies, self.requests = list(replies), []

    def stream(self, method, url, headers, timeout, json):
        self.requests.append({"url": url, **json, "messages": list(json["messages"])})
        return SSE(self.replies.pop(0))


class SSE:
    """A streamed response: `lines` as the server sends them."""

    status_code = 200

    def __init__(self, lines):
        self.lines = lines

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.closed = True

    def raise_for_status(self):
        pass

    def iter_lines(self):
        return iter(self.lines)


def completion(content=None, tool_calls=None, finish="stop"):
    """SSE lines: the text in two pieces, each tool call's arguments in two pieces, then finish and usage."""
    import json

    def chunk(delta=None, **more):
        return "data: " + json.dumps({"model": "qwen/qwen3.8-flash", "choices": [{"delta": delta, **more}] if delta is not None else []} | (
            {"usage": more["usage"], "choices": []} if "usage" in more else {}))  # fmt: skip

    lines = [": OPENROUTER PROCESSING", ""]
    if content:
        half = len(content) // 2
        lines += [chunk({"content": content[:half]}), chunk({"content": content[half:]})]
    for i, call in enumerate(tool_calls or []):
        args = call["function"]["arguments"]
        lines.append(chunk({"tool_calls": [{"index": i, "id": call["id"], "type": "function", "function": {"name": call["function"]["name"], "arguments": args[:5]}}]}))
        lines.append(chunk({"tool_calls": [{"index": i, "function": {"arguments": args[5:]}}]}))
    return [*lines, chunk({}, finish_reason=finish), chunk(usage={"prompt_tokens": 100, "completion_tokens": 10}), "data: [DONE]"]


def test_openai_compatible_tool_round(toolbox):  # noqa: F811
    from fco_meta.chatbot.llm import OpenAIChat

    call = {"id": "c1", "type": "function", "function": {"name": "recommend_players", "arguments": '{"team_color": "아스널", "role": "DM"}'}}
    http = FakeHttp([completion(tool_calls=[call], finish="tool_calls"), completion("아스널 볼란치는 볼란치R입니다.")])
    chat = OpenAIChat(http, toolbox, model="qwen/qwen3.8-flash", base_url="https://example.test/v1", api_key="k")
    gen = chat.ask_stream("아스널 볼란치 추천")
    pieces = []
    while True:
        try:
            pieces.append(next(gen))
        except StopIteration as done:
            turn = done.value
            break
    assert [e for e in pieces if isinstance(e, str)] == ["아스널 볼란치는", " 볼란치R입니다."]  # 글은 오는 대로 흘려보낸다
    assert turn.text == "아스널 볼란치는 볼란치R입니다." and turn.tool_calls == [("recommend_players", {"team_color": "아스널", "role": "DM"})]
    first, second = http.requests
    assert first["url"] == "https://example.test/v1/chat/completions" and first["messages"][0]["role"] == "system"
    assert first["tools"][0]["type"] == "function" and first["tool_choice"] == "auto"
    assert second["messages"][2]["tool_calls"] == [call] and second["messages"][3]["role"] == "tool"
    assert second["messages"][3]["tool_call_id"] == "c1" and chat.tokens == {"input": 200, "output": 20}


def test_openai_compatible_thoughts_from_reasoning_content(toolbox):  # noqa: F811
    # OpenGateway(DeepSeek)는 생각을 delta.reasoning_content로 보낸다 (OpenRouter는 delta.reasoning)
    import json

    from fco_meta.chatbot.llm import OpenAIChat, Thought

    lines = completion("답입니다.")
    lines.insert(2, "data: " + json.dumps({"choices": [{"delta": {"reasoning_content": "먼저 생각"}}]}))
    chat = OpenAIChat(FakeHttp([lines]), toolbox, model="deepseek/deepseek-v4.1-flash-eco", base_url="https://example.test/v1", api_key="k")
    gen, pieces = chat.ask_stream("질문", thoughts=True), []
    while True:
        try:
            pieces.append(next(gen))
        except StopIteration:
            break
    assert [p.text for p in pieces if isinstance(p, Thought)] == ["먼저 생각"]


def test_thoughts_go_back_from_the_third_request_only(toolbox):  # noqa: F811
    # 두 번에 끝나는 질문은 그대로 두고, 세 번째 요청부터 앞의 생각을 모두 돌려보낸다 (OpenRouter의 delta.reasoning은 보내지 않는다)
    import json

    from fco_meta.chatbot.llm import OpenAIChat

    def round_(n, field="reasoning_content", **kw):
        lines = completion(**kw)
        for part in (f"생각{n}", "끝"):
            lines.insert(-3, "data: " + json.dumps({"choices": [{"delta": {field: part}}]}))
        return lines

    def replies(field="reasoning_content"):
        calls = [{"id": f"c{n}", "type": "function", "function": {"name": "recommend_players", "arguments": json.dumps({"team_color": "아스널", "role": r})}}
                 for n, r in enumerate(("DM", "CB"), 1)]
        return [round_(1, field, tool_calls=[calls[0]], finish="tool_calls"), round_(2, field, tool_calls=[calls[1]], finish="tool_calls"), round_(3, field, content="답입니다."),
                round_(4, field, content="다음 답입니다.")]

    def sent(http):
        return [[m["reasoning_content"] for m in r["messages"] if "reasoning_content" in m] for r in http.requests]

    http = FakeHttp(replies())
    chat = OpenAIChat(http, toolbox, model="deepseek/deepseek-v4.1-flash-eco", base_url="https://example.test/v1", api_key="k")
    chat.ask("질문")
    chat.ask("다음 질문")  # 지난 질문의 생각은 넘기지 않는다
    assert sent(http) == [[], [], ["생각1끝", "생각2끝"], []]

    http = FakeHttp(replies("reasoning"))
    OpenAIChat(http, toolbox, model="openai/gpt-6-luna", base_url="https://example.test/v1", api_key="k").ask("질문")
    assert sent(http) == [[], [], []]


def test_thoughts_stream_piece_by_piece_before_the_answer(toolbox):  # noqa: F811
    # 생각을 다 모았다 보내면 화면의 '생각함' 시간이 0.0초가 된다 → 조각마다 바로 보낸다
    import json

    from fco_meta.chatbot.llm import OpenAIChat, Thought

    lines = completion("답입니다.")
    for i, part in enumerate(["먼저 ", "생각"]):
        lines.insert(2 + i, "data: " + json.dumps({"choices": [{"delta": {"reasoning_content": part}}]}))
    chat = OpenAIChat(FakeHttp([lines]), toolbox, model="m", base_url="https://example.test/v1", api_key="k")
    pieces = list(chat.ask_stream("질문", thoughts=True))
    thoughts = [i for i, p in enumerate(pieces) if isinstance(p, Thought)]
    assert [pieces[i].text for i in thoughts] == ["먼저 ", "생각"]
    assert thoughts[-1] < next(i for i, p in enumerate(pieces) if isinstance(p, str))


def test_openai_compatible_request_is_cut_at_the_deadline(toolbox, monkeypatch):  # noqa: F811
    import time

    import pytest

    from fco_meta.chatbot import llm
    from fco_meta.chatbot.llm import AnswerTimeout

    def keepalive():  # 연결 유지 신호만 보내며 답하지 않는 서버 (읽기 타임아웃이 끝나지 않음)
        for _ in range(100):
            time.sleep(0.05)
            yield ": OPENROUTER PROCESSING"

    class Hanging:
        def stream(self, *a, **k):
            return SSE(keepalive())

    monkeypatch.setattr(llm, "MIN_REQUEST_TIMEOUT", 0)
    chat = llm.OpenAIChat(Hanging(), toolbox, model="m", api_key="k")
    chat.deadline = 0.3
    started = time.monotonic()
    with pytest.raises(AnswerTimeout):
        chat.ask("q")
    assert time.monotonic() - started < 2  # 서버가 답하지 않아도 전체 시간에서 끊는다


def test_a_figure_left_unverified_is_not_evidence_for_the_next_answer(toolbox):  # noqa: F811
    from fco_meta.chatbot.llm import OpenAIChat

    call = {"id": "c1", "type": "function", "function": {"name": "recommend_players", "arguments": '{"team_color": "아스널", "role": "DM"}'}}
    again = {**call, "id": "c2", "function": {**call["function"], "arguments": '{"team_color": "아스널", "role": "ST"}'}}
    http = FakeHttp([completion(tool_calls=[call], finish="tool_calls"), completion("볼란치R 사용률은 77.7%입니다."),
                     completion(tool_calls=[again], finish="tool_calls"), completion("아까 말한 대로 77.7%입니다.")])  # fmt: skip
    chat = OpenAIChat(http, toolbox, model="m", api_key="k")
    chat.ask("아스널 볼란치 추천")
    assert chat.unverified == ["77.7%"]  # 하나뿐이라 다시 쓰지는 않는다
    chat.ask("아스널 공격수는?")
    assert chat.unverified == ["77.7%"]  # 앞 답에 있었다는 이유로 확인된 수치가 되지 않는다


def test_squad_check_tracks_success_and_later_changes():
    from fco_meta.chatbot.llm import unchecked_squad

    assert unchecked_squad(False, "squad_candidates", {}, False)
    assert unchecked_squad(True, "check_squad", {"ok": False}, False)
    assert unchecked_squad(True, "check_squad", {"error": "bad picks"}, True)
    assert not unchecked_squad(True, "check_squad", {"ok": True}, False)
    assert unchecked_squad(False, "squad_candidates", {}, False)
    assert not unchecked_squad(True, "recommend_squad", {"lineup": [{}]}, False)


def test_prior_answer_is_not_numeric_evidence(toolbox):
    client = FakeClient([
        message(tool_use("list_formations", {}), stop="tool_use"),
        message(text("사용률은 77.7%입니다.")),
    ])
    chat = ClaudeChat(client, toolbox)
    chat.remember("이전 질문", "사용률은 77.7%입니다.")
    chat.ask("포메이션 사용률")
    assert chat.unverified == ["77.7%"]


def test_tool_calls_stop_at_the_cap_and_the_model_answers_with_what_it_has(toolbox):  # noqa: F811
    # 한 번에 여러 도구를 부르면 ROUNDS로는 못 막는다: MAX_TOOL_CALLS 넘는 호출은 실행하지 않고, 다음 번은 도구 없이 답만
    from fco_meta.chatbot.llm import MAX_TOOL_CALLS, OpenAIChat

    calls = [{"id": f"c{i}", "type": "function", "function": {"name": "recommend_players", "arguments": f'{{"team_color": "아스널", "role": "DM", "top_n": {i + 1}}}'}}
             for i in range(MAX_TOOL_CALLS + 5)]  # fmt: skip
    http = FakeHttp([completion(tool_calls=calls, finish="tool_calls"), completion("지금까지 결과로 답합니다.")])
    chat = OpenAIChat(http, toolbox, model="m", base_url="https://example.test/v1", api_key="k")
    gen = chat.ask_stream("팀컬러마다 다 찾아줘")
    while True:
        try:
            next(gen)
        except StopIteration as done:
            turn = done.value
            break
    assert len(turn.tool_calls) == MAX_TOOL_CALLS and turn.text == "지금까지 결과로 답합니다."
    second = http.requests[1]
    assert second["tool_choice"] == "none"  # 상한에 닿은 다음 번은 도구 없이
    refused = [m for m in second["messages"] if m["role"] == "tool" and "한도" in m["content"]]
    assert len(refused) == 5


def _drain(gen):
    while True:
        try:
            next(gen)
        except StopIteration as done:
            return done.value


def test_after_wrap_up_time_the_model_answers_without_tools_or_thinking(toolbox):  # noqa: F811
    # 마무리 시각(wrap_after)이 지나면 다음 요청은 도구 없이(tool_choice none), 생각도 끈 채(reasoning enabled false) 답만
    from fco_meta.chatbot.llm import OpenAIChat

    clock = [0.0]
    call = {"id": "c1", "type": "function", "function": {"name": "recommend_players", "arguments": '{"team_color": "아스널", "role": "DM"}'}}
    http = FakeHttp([completion(tool_calls=[call], finish="tool_calls"), completion("지금까지 결과로 답합니다.")])
    chat = OpenAIChat(http, toolbox, model="m", base_url="https://example.test/v1", api_key="k", now=lambda: clock[0])
    gen = chat.ask_stream("질문", deadline=360, wrap_after=300)
    next(gen)  # 첫 요청이 끝나고 도구를 부르는 동안 시간이 흐른다
    clock[0] = 301
    turn = _drain(gen)
    assert turn.text == "지금까지 결과로 답합니다."
    first, second = http.requests
    assert first["tool_choice"] == "auto" and "reasoning" not in first
    assert second["tool_choice"] == "none" and second["reasoning"] == {"enabled": False}


def test_thinking_past_wrap_up_time_is_dropped_for_a_plain_answer(toolbox):  # noqa: F811
    # 아직 생각만 하는 중에 마무리 시각을 넘기면 그 요청은 버리고 바로 답만 (답을 쓰기 시작했으면 끝까지 둔다)
    import json

    from fco_meta.chatbot.llm import OpenAIChat

    clock = [0.0]
    thinking = [": OPENROUTER PROCESSING"] + ["data: " + json.dumps({"choices": [{"delta": {"reasoning_content": "생각"}}]})] * 3

    class SlowClock(FakeHttp):  # 첫 요청의 생각 줄을 받는 사이 305초가 된다
        def stream(self, method, url, headers, timeout, json):
            res = super().stream(method, url, headers=headers, timeout=timeout, json=json)
            clock[0] = 305
            return res

    http = SlowClock([thinking, completion("바로 답합니다.")])
    chat = OpenAIChat(http, toolbox, model="m", base_url="https://example.test/v1", api_key="k", now=lambda: clock[0])
    turn = _drain(chat.ask_stream("질문", deadline=360, wrap_after=300))
    assert turn.text == "바로 답합니다." and len(http.requests) == 2
    assert http.requests[1]["tool_choice"] == "none" and http.requests[1]["reasoning"] == {"enabled": False}


def test_timeout_message_names_the_deadline_that_applied(toolbox):  # noqa: F811
    from fco_meta.chatbot.llm import AnswerTimeout, describe_error

    assert "360초" in describe_error(AnswerTimeout("m 응답 없음 (상한 360초)")) and "120초" not in describe_error(AnswerTimeout("m 응답 없음 (상한 360초)"))


def test_cancel_stops_the_model_loop(toolbox):  # noqa: F811
    # 웹이 연결 끊김에 cancel을 켜면 모델 요청·도구를 더 진행하지 않는다
    import threading

    import pytest

    from fco_meta.chatbot.llm import Cancelled, OpenAIChat

    cancel = threading.Event()
    cancel.set()
    http = FakeHttp([completion("답")])
    chat = OpenAIChat(http, toolbox, model="m", base_url="https://example.test/v1", api_key="k")
    with pytest.raises(Cancelled):
        _drain(chat.ask_stream("질문", cancel=cancel))
    assert http.requests == []  # 요청을 보내기 전에 멈춘다


@pytest.mark.parametrize("base_url", ["https://apis.opengateway.ai/v1", "https://openrouter.ai/api/v1"])
def test_gateway_records_ids_without_using_stream_cost(toolbox, base_url):  # noqa: F811
    from fco_meta.chatbot.llm import OpenAIChat

    replies = [
        ['data: {"id":"gen-interrupted","choices":[{"delta":{"content":"답"}}]}'],
        ['data: {"id":"gen-free","usage":{"prompt_tokens":2,"completion_tokens":1,"cost":0},"choices":[]}'],
        ['data: {"id":"gen-paid","usage":{"prompt_tokens":2,"completion_tokens":1,"cost":0.000012},"choices":[]}'],
    ]
    chat = OpenAIChat(FakeHttp(replies), toolbox, model="m", base_url=base_url, api_key="test")
    stream = chat.ask_stream("질문")
    assert next(stream) == "답"
    stream.close()
    assert chat.cost_calls == [{"gateway": base_url, "id": "gen-interrupted", "cost": None}]
    chat.ask("다시 질문")
    assert chat.cost_calls == [{"gateway": base_url, "id": "gen-free", "cost": None}]
    chat.ask("또 질문")
    assert chat.cost_calls == [{"gateway": base_url, "id": "gen-paid", "cost": None}]


@pytest.mark.parametrize("base_url", ["https://apis.opengateway.ai/v1", "https://openrouter.ai/api/v1"])
def test_generation_cost_lookup_retries_a_pending_charge(toolbox, base_url):  # noqa: F811
    import httpx

    from fco_meta.chatbot.llm import OpenAIChat

    requests = []

    def response(request):
        requests.append(request)
        assert request.method == "GET" and str(request.url) == base_url + "/generation?id=gen-pending"
        assert request.headers["Authorization"] == "Bearer test"
        if len(requests) == 1:
            return httpx.Response(404, headers={"Retry-After": "0"})
        return httpx.Response(200, json={"data": {"total_cost": 0.001234}})

    with httpx.Client(transport=httpx.MockTransport(response)) as http:
        chat = OpenAIChat(http, toolbox, model="m", base_url=base_url, api_key="test")
        assert chat.lookup_cost("gen-pending") == 0.001234
    assert len(requests) == 2


def test_unlimited_turn_can_repeat_tools_past_time_round_and_batch_limits(toolbox):
    from fco_meta.chatbot.llm import MAX_TOOL_CALLS, MAX_TOOL_ROUNDS, OpenAIChat

    clock = [0.0]
    call = {"id": "c", "type": "function", "function": {"name": "list_formations", "arguments": "{}"}}
    batch = completion(tool_calls=[call], finish="tool_calls")
    http = FakeHttp([batch] * (MAX_TOOL_CALLS + 1) + [completion("완료")])
    chat = OpenAIChat(http, toolbox, model="m", base_url="https://example.test", api_key="k", now=lambda: clock[0])
    for i in range(12):
        chat.remember(f"질문{i}", "답")
    gen = chat.ask_stream("계속", deadline=360, wrap_after=300, unlimited=True)
    next(gen)
    clock[0] = 720
    turn = _drain(gen)
    assert MAX_TOOL_ROUNDS < MAX_TOOL_CALLS == 30
    assert len(turn.tool_calls) == 31 and turn.text == "완료"
    assert any(m.get("content") == "질문0" for m in http.requests[0]["messages"])
    assert not chat.unlimited


def test_web_research_read_only_report_and_one_delegation(toolbox, monkeypatch):
    import json
    import httpx
    from fco_meta.chatbot import research
    from fco_meta.chatbot.llm import OpenAIChat

    monkeypatch.delenv("OPENROUTER_API_KEY", raising=False)
    assert not research.configured()
    monkeypatch.setenv("OPENROUTER_API_KEY", "fixture-key")
    assert research.configured()
    requests = []

    def respond(request):
        body = json.loads(request.content)
        requests.append(body)
        assert str(request.url) == "https://openrouter.ai/api/v1/responses"
        assert request.headers["Authorization"] == "Bearer fixture-key"
        assert body["model"] == "openai/gpt-6-luna"
        assert [tool["type"] for tool in body["tools"]] == ["openrouter:web_search", "openrouter:web_fetch"]  # 읽기 도구 둘뿐
        assert body["store"] is False and body["stream"] is True and "max_tool_calls" not in body
        assert {"type": "max_cost", "max_cost_in_dollars": research.MAX_COST} in body["stop_server_tools_when"]
        search = {"type": "openrouter:web_search", "action": {"type": "search", "query": "이벤트 연장"}}
        done = {"status": "completed", "output": [search, {"type": "message", "content": [
            {"type": "output_text", "text": "공지에서 연장을 확인했습니다.", "annotations": [
                {"type": "url_citation", "title": "변경 공지", "url": "https://example.org/notice"}]}]}]}
        sse = [{"type": "response.output_item.done", "item": search}, {"type": "response.completed", "response": done}]
        return httpx.Response(200, text="".join(f"data: {json.dumps(e)}\n\n" for e in sse) + "data: [DONE]\n\n")

    client = httpx.AsyncClient(transport=httpx.MockTransport(respond))
    monkeypatch.setattr(research.httpx, "AsyncClient", lambda **kw: client)
    def call(id, plan):
        return {"id": id, "type": "function", "function": {"name": "escalate", "arguments": json.dumps({"plan": plan, "kind": "official"})}}
    http = FakeHttp([completion(tool_calls=[call("1", "이벤트 변경 공지"), call("2", "다시 확인")], finish="tool_calls"),
                     completion("변경 공지를 확인했습니다."), completion("일반 답")])
    chat = OpenAIChat(http, toolbox, model="fixture", api_key="k")
    events = list(chat.ask_stream("수령 기한 연장됐어?", research_enabled=True))
    result = next(e.result for e in events if getattr(e, "name", "") == "escalate" and hasattr(e, "result"))
    kinds = [type(e).__name__ for e in events if type(e).__name__ in ("ToolCall", "ResearchStep", "ToolResult")]
    assert kinds[:3] == ["ToolCall", "ResearchStep", "ToolResult"]
    assert next(e.step for e in events if type(e).__name__ == "ResearchStep") == {"kind": "search", "text": "이벤트 연장"}
    assert len(requests) == 1 and result["sources"][0]["title"] == "변경 공지"
    assert "https://example.org/notice" in http.requests[1]["messages"][-2]["content"]
    assert "steps" not in json.loads(http.requests[1]["messages"][-2]["content"])
    chat.ask("카드 가격")
    assert research.TOOL in http.requests[0]["tools"] and research.TOOL not in http.requests[-1]["tools"]


def test_research_rejects_uncited_output_and_cancels_pending_request(monkeypatch):
    import asyncio
    import httpx
    from fco_meta.chatbot import research
    from fco_meta.chatbot.llm import Cancelled

    assert "error" in research.report({"output": [{"type": "message", "content": [
        {"type": "output_text", "text": "미확인", "annotations": []}]}]})
    # OpenRouter: 모든 인용이 uncited — 본문에 링크로 단 것만 출처
    linked, unlinked = "https://fconline.nexon.com/a", "https://fconlab.com/board"
    found = research.report({"status": "completed", "output": [{"type": "message", "content": [
        {"type": "output_text", "text": f"[공지]({linked}) 확인", "annotations": [
            {"type": "url_citation", "url": u, "title": "t", "uncited": True} for u in (linked, unlinked)]}]}]})
    assert [s["url"] for s in found["sources"]] == [linked]
    home = research.report({"status": "completed", "output": [{"type": "message", "content": [  # 앞부분만 겹치는 주소는 아님
        {"type": "output_text", "text": f"[공지]({linked}/view?n=1)", "annotations": [
            {"type": "url_citation", "url": u, "title": "t", "uncited": True} for u in (linked, f"{linked}/view?n=1")]}]}]})
    assert [s["url"] for s in home["sources"]] == [f"{linked}/view?n=1"]
    # 인용 목록에 없어도 열람에 성공한 페이지를 본문에 링크로 달았으면 출처 (Qwen 형식), 실패한 열람은 아님
    fetched = research.report({"status": "completed", "output": [
        {"type": "openrouter:web_fetch", "url": linked, "title": "공지", "status": "completed", "httpStatus": 200},
        {"type": "openrouter:web_fetch", "url": unlinked, "status": "completed", "httpStatus": 403},
        {"type": "message", "content": [{"type": "output_text", "text": f"{linked}, {unlinked} 확인", "annotations": []}]}]})
    assert fetched["sources"] == [{"url": linked, "title": "공지"}]
    assert research.steps({"output": [
        {"type": "reasoning"},
        {"type": "openrouter:web_search", "action": {"type": "search", "query": "FC 온라인 이벤트"}},
        {"type": "openrouter:web_fetch", "url": linked, "title": "공지", "status": "completed", "httpStatus": 200},
        {"type": "openrouter:web_fetch", "url": unlinked, "status": "completed", "httpStatus": 403}]}) == [
        {"kind": "search", "text": "FC 온라인 이벤트"},
        {"kind": "fetch", "text": linked, "title": "공지", "ok": True},
        {"kind": "fetch", "text": unlinked, "title": None, "ok": False}]
    monkeypatch.setenv("OPENROUTER_API_KEY", "fixture")
    started, closed = [], []

    async def pending(request):
        started.append(True)
        try:
            await asyncio.sleep(5)
        finally:
            closed.append(True)

    def stop():
        if started:
            raise Cancelled()

    client = httpx.AsyncClient(transport=httpx.MockTransport(pending))
    monkeypatch.setattr(research.httpx, "AsyncClient", lambda **kw: client)
    with pytest.raises(Cancelled):
        asyncio.run(research.investigate("패치 확인", 1, stop))
    assert closed


def test_research_budgets_and_review_evidence():
    from fco_meta.chatbot import research

    for kind, limits in {"official": [1, 1], "event_list": [2], "review": [2, 2],
                         "patch_reaction": [2, 3], "other": [2, 2]}.items():
        tools = research.web_tools(kind)
        assert [tool["parameters"]["max_uses"] for tool in tools] == limits
        assert tools[-1]["type"] == "openrouter:web_fetch" and tools[-1]["parameters"]["engine"] == "exa"

    url = "https://example.org/post"
    quote = "SPT 테오 +5는 방향 전환이 빨랐다."
    message = {"type": "message", "content": [{"type": "output_text", "text":
        f"{url}\t{quote}\n{url}\t다른 의견\n{url}/other\t{quote}", "annotations": [{"url": url}]}]}
    opened = {"type": "openrouter:web_fetch", "url": url, "status": "completed",
              "httpStatus": 200, "content": quote}
    def verify(*items):
        return research.review_report({"status": "completed", "output": [message, *items]})

    assert verify(opened)["report"] == f"{quote} [{url}]({url})"
    assert "error" in verify()
    assert "error" in verify(dict(opened, httpStatus=430))
    assert "error" in verify(dict(opened, content=None))

    # 실측(UC 즐라탄): 모델이 '# ', 닉네임·링크를 건너뛰고 이어 붙이거나 본문에 없는 한 줄을 덧붙인다 → 원문에 있는 구간만 남긴다
    page = ("2026.09.24 15:46 # 즐라탄 SPT 쓰다가 UC 넘어간 후기 요즘리사쩔지않냐 https://www.fmkorea.com/1 복사 "
            "부자들은 백금 쓰겠지만 나처럼 소과금이라 20억대로 SPT 10카 / UC 9카 고민중인 사람이 많을 거 같아서 참고하라고 써봄")
    joined = ("2026.09.24 15:46 즐라탄 SPT 쓰다가 UC 넘어간 후기 부자들은 백금 쓰겠지만 나처럼 소과금이라 "
              "20억대로 SPT 10카 / UC 9카 고민중인 사람이 많을 거 같아서 참고하라고 써봄 한줄평: 왜 좋지..?")
    assert research._verbatim(joined, page, reach=0) == [
        "즐라탄 SPT 쓰다가 UC 넘어간 후기",
        "부자들은 백금 쓰겠지만 나처럼 소과금이라 20억대로 SPT 10카 / UC 9카 고민중인 사람이 많을 거 같아서 참고하라고 써봄"]
    # 조각 앞뒤의 원문을 붙여 주어가 빠지지 않게: "SPT는 둔해서"를 "둔해서"로 잘라 UC 단점으로 읽은 실측
    review = "차이점은 체감에서 드러남 SPT는 둔해서 트릭스터를 달아도 드리블 치거나 개인기 칠때 좀 답답하고 UC는 가벼움"
    assert research._verbatim("둔해서 트릭스터를 달아도 드리블 치거나 개인기 칠때", review)[0].find("SPT는 둔해서") >= 0
    # 실측(11월 패치): 조각이 '4) … 득점'에서 끊겨 메인 모델이 2)의 '문구 개선'과 이어 붙였다 → 항목 번호·문장 끝까지
    notice = ("2) 이적시장 문구가 개선됩니다. 3) 왼발 ZDD에 커브가 적용되지 않던 현상이 수정됩니다. "
              "4) (올드 트래포드 경기장 한정) 경기장에서 득점 시 연출이 추가됩니다. 5) 기타")
    assert research._verbatim("수정됩니다. 4) (올드 트래포드 경기장 한정) 경기장에서 득점", notice) == [
        "3) 왼발 ZDD에 커브가 적용되지 않던 현상이 수정됩니다. 4) (올드 트래포드 경기장 한정) 경기장에서 득점 시 연출이 추가됩니다."]
    assert research._verbatim("지어낸 후기 문장입니다 정말 좋아요", page) == []
    curly = {"type": "message", "content": [{"type": "output_text", "text": f"{url}\t“{quote}”"}]}
    assert research.review_report({"status": "completed", "output": [curly, opened]})["report"].startswith(quote)


def test_manager_question_forces_mode_on_data_tools(toolbox):  # noqa: F811
    asked = message(tool_use("list_formations", {}), stop="tool_use")
    client = FakeClient([asked, message(text("감독모드 기준이에요."))])
    seen = []
    run = toolbox.run
    toolbox.run = lambda name, args, **kw: (seen.append(args), run(name, args, **kw))[1]
    ClaudeChat(client, toolbox).ask("감독모드 포메이션 뭐 많이 써?")
    assert seen == [{"mode": "manager"}]  # 모델이 mode를 빠뜨려도 감독모드로


def test_parallel_tool_calls_when_thread_safe_and_sequential_fallback(toolbox):  # noqa: F811
    import json
    import threading
    import time

    from fco_meta.chatbot.llm import ToolResult

    class _ThreadSafeWrapper:
        thread_safe = True

        def __init__(self, delay_by_tool: dict[str, float]):
            self.delay_by_tool = delay_by_tool
            self._local = threading.local()
            self.active = 0
            self.max_active = 0
            self._guard = threading.Lock()
            self.executed: list[str] = []

        @property
        def last_db_wait_ms(self):
            return getattr(self._local, "last_db_wait_ms", None)

        @last_db_wait_ms.setter
        def last_db_wait_ms(self, val):
            self._local.last_db_wait_ms = val

        def run(self, name, args):
            with self._guard:
                self.executed.append(name)
                self.active += 1
                self.max_active = max(self.max_active, self.active)
            try:
                time.sleep(self.delay_by_tool.get(name, 0.0))
                wait_val = 1.5 if name == "get_player_detail" else 3.5
                self.last_db_wait_ms = wait_val
                return json.dumps({"tool": name, "args": args}, ensure_ascii=False), False
            finally:
                with self._guard:
                    self.active -= 1

        def evidence(self, name, result):
            return f"{name}: ok"

    # 1) thread_safe=True + 읽기 전용 2개 병렬 실행 → 동시 실행 및 원래 순서·스레드별 db_wait_ms 보존
    asked = message(
        tool_use("get_player_detail", {"name": "a"}, id="t1"),
        tool_use("get_card_reviews", {"name": "b"}, id="t2"),
        stop="tool_use",
    )
    client = FakeClient([asked, message(text("완료"))])
    wrapper = _ThreadSafeWrapper({"get_player_detail": 0.08, "get_card_reviews": 0.08})
    t0 = time.perf_counter()
    events = list(_events(ClaudeChat(client, wrapper).ask_stream("정보 알려줘")))
    elapsed = time.perf_counter() - t0
    assert elapsed < 0.14
    assert wrapper.max_active == 2
    trs = [e for e in events if isinstance(e, ToolResult)]
    assert [(tr.name, tr.db_wait_ms) for tr in trs] == [("get_player_detail", 1.5), ("get_card_reviews", 3.5)]
    tool_results_msg = client.requests[1]["messages"][2]["content"]
    assert [r["tool_use_id"] for r in tool_results_msg] == ["t1", "t2"]

    # 2) edit_squad_maker 포함 시 직렬 실행 폴백
    asked_seq = message(
        tool_use("get_player_detail", {"name": "a"}, id="t1"),
        tool_use("edit_squad_maker", {"action": "clear"}, id="t2"),
        stop="tool_use",
    )
    wrapper2 = _ThreadSafeWrapper({"get_player_detail": 0.03, "edit_squad_maker": 0.03})
    ClaudeChat(FakeClient([asked_seq, message(text("완료"))]), wrapper2).ask("초기화")
    assert wrapper2.max_active == 1

    # 3) 일반 Toolbox (thread_safe 없음)도 직렬 폴백
    asked_plain = message(
        tool_use("list_formations", {}, id="t1"),
        tool_use("resolve_terms", {"role": "DM"}, id="t2"),
        stop="tool_use",
    )
    turn_plain = ClaudeChat(FakeClient([asked_plain, message(text("완료"))]), toolbox).ask("포메랑 수미 확인")
    assert [n for n, _ in turn_plain.tool_calls] == ["list_formations", "resolve_terms"]


def _player_call(i):
    return {"id": f"c{i}", "type": "function", "function": {"name": "recommend_players", "arguments": f'{{"team_color": "아스널", "role": "DM", "top_n": {i + 1}}}'}}


def _last_tool_texts(request):
    return [m["content"] for m in request["messages"] if m["role"] == "tool"]


def test_remaining_tool_budget_is_told_from_the_10th_request(toolbox):  # noqa: F811
    from fco_meta.chatbot.llm import MAX_TOOL_ROUNDS, NOTICE_AT_ROUNDS, OpenAIChat

    replies = [completion(tool_calls=[_player_call(i)], finish="tool_calls") for i in range(MAX_TOOL_ROUNDS)]
    http = FakeHttp([*replies, completion("답")])
    chat = OpenAIChat(http, toolbox, model="m", base_url="https://example.test", api_key="k")
    _drain(chat.ask_stream("계속"))
    # requests[n]은 도구 요청 n번의 결과까지 담는다
    assert all("[안내]" not in _last_tool_texts(http.requests[n])[-1] for n in range(1, NOTICE_AT_ROUNDS))
    assert "남은 도구 요청 5번" in _last_tool_texts(http.requests[NOTICE_AT_ROUNDS])[-1]
    assert "남은 도구 요청 1번" in _last_tool_texts(http.requests[MAX_TOOL_ROUNDS - 1])[-1]
    assert "도구를 더 부를 수 없" in _last_tool_texts(http.requests[MAX_TOOL_ROUNDS])[-1]
    assert http.requests[MAX_TOOL_ROUNDS]["tool_choice"] == "none"


def test_remaining_tool_budget_is_told_when_calls_reach_22_first(toolbox):  # noqa: F811
    from fco_meta.chatbot.llm import NOTICE_AT_CALLS, OpenAIChat

    http = FakeHttp([completion(tool_calls=[_player_call(i) for i in range(NOTICE_AT_CALLS)], finish="tool_calls"), completion("답")])
    chat = OpenAIChat(http, toolbox, model="m", base_url="https://example.test", api_key="k")
    _drain(chat.ask_stream("많이"))
    texts = _last_tool_texts(http.requests[1])
    assert "남은 도구 호출 8개" in texts[-1] and all("[안내]" not in t for t in texts[:-1])


def test_unlimited_turn_gets_no_tool_budget_notice(toolbox):  # noqa: F811
    from fco_meta.chatbot.llm import MAX_TOOL_ROUNDS, OpenAIChat

    replies = [completion(tool_calls=[_player_call(i)], finish="tool_calls") for i in range(MAX_TOOL_ROUNDS + 2)]
    http = FakeHttp([*replies, completion("답")])
    chat = OpenAIChat(http, toolbox, model="m", base_url="https://example.test", api_key="k")
    _drain(chat.ask_stream("계속", unlimited=True))
    assert all("[안내]" not in t for r in http.requests for t in _last_tool_texts(r))


def test_dsml_in_the_answer_is_not_shown_and_raises(toolbox):  # noqa: F811
    from fco_meta.chatbot.llm import OpenAIChat

    http = FakeHttp([completion("<｜DSML｜ calls><｜DSML｜ invoke name=\"recommend_squad\">")])
    chat = OpenAIChat(http, toolbox, model="m", base_url="https://example.test", api_key="k")
    shown = []
    gen = chat.ask_stream("스쿼드")
    with pytest.raises(RuntimeError, match="DSML"):
        for ev in gen:
            shown.append(ev)
    assert not any(isinstance(s, str) and "DSML" in s for s in shown)
    assert chat.tokens["output"] == 10  # 집계는 남는다


def test_definitions_are_sent_once_per_question():
    from fco_meta.chatbot.llm import _new_definitions

    defined = set()
    first = {"rows": [1], "definitions": {"usage_rate": "비율", "sort": "가격순"}}
    assert _new_definitions(first, defined) == first
    assert _new_definitions({"rows": [2], "definitions": {"usage_rate": "비율"}}, defined) == {"rows": [2]}  # 이미 보낸 설명
    # 뜻이 다르거나 새로 생긴 설명은 다시 보낸다
    assert _new_definitions({"definitions": {"usage_rate": "다른 뜻", "sort": "가격순"}}, defined) == {"definitions": {"usage_rate": "다른 뜻"}}
    assert first["definitions"] == {"usage_rate": "비율", "sort": "가격순"}  # 화면·수치 검사가 쓰는 원본은 그대로
