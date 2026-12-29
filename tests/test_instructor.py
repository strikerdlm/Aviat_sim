import json
from unittest.mock import Mock

import pytest
import requests

import instructor

SDP = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"


def test_all_records_including_tied_timestamps():
    rows = instructor.samples(instructor.ROOT / "Data.csv")
    assert len(rows) == 160
    assert [r["alt"] for r in rows if r["t"] == 73295] == [1441, 1026]
    assert sorted(r["row"] for r in rows) == list(range(2, 162))
    assert all(a["t"] <= b["t"] for a, b in zip(rows, rows[1:]))
    assert rows[-1]["t"] == 73298


def test_missing_values_and_bad_time(tmp_path):
    path = tmp_path / "data.csv"
    header = "Local Hour,Local Minute,Local Second,Altitude Radar,Vertical Speed\n"
    path.write_text(header + "0,1,2,NaN,unknown\n")
    row = instructor.samples(path)[0]
    assert row["alt"] is None and row["vs"] is None
    path.write_text(header + "1,2,60,1,1\n")
    with pytest.raises(ValueError):
        instructor.samples(path)


def test_offer_relay_server_only_and_rerun(monkeypatch):
    post = Mock(return_value=Mock(status_code=201, text=SDP))
    monkeypatch.setattr(requests, "post", post)
    state = {}
    request = {"nonce": "test-0001", "lang": "es", "offer": SDP}
    assert not instructor.handle_offer(state, request, "", 0)
    assert instructor.handle_offer(state, request, "offline", 0)
    assert not instructor.handle_offer(state, request, "offline", 2)
    assert "offline" not in json.dumps(state)
    assert state["rtc_reply"]["answer"] == SDP
    assert instructor.handle_offer(
        state, {**request, "nonce": "test-0002"}, "offline", 2
    )
    assert state["rtc_reply"]["error"] == "cooldown"
    post.assert_called_once()
    kwargs = post.call_args.kwargs
    assert kwargs["headers"]["Authorization"] == "Bearer offline"
    config = json.loads(kwargs["files"]["session"][1])
    assert "Spanish" in config["instructions"]
    assert config["audio"]["input"]["turn_detection"]["interrupt_response"]
    assert {t["name"] for t in config["tools"]} == {
        "get_context",
        "set_playback",
        "seek",
        "focus",
        "quiz",
        "debrief",
    }


def test_bad_offer_and_provider_error(monkeypatch):
    post = Mock(side_effect=requests.Timeout("not for the browser"))
    monkeypatch.setattr(requests, "post", post)
    with pytest.raises(ValueError):
        instructor.exchange("wrong", "en", "offline")
    post.assert_not_called()
    state = {}
    instructor.handle_offer(state, {"nonce": "test-0010", "offer": SDP}, "offline", 9)
    assert state["rtc_reply"] == {"nonce": "test-0010", "error": "unavailable"}
