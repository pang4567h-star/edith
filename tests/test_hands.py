"""Hand control is switched by whole sentences, without a brain turn."""
import pytest

import server


@pytest.mark.parametrize("text,action", [
    ("손동작 켜 줘", "on"), ("헤이 이디스, 손동작 켜줘", "on"), ("손동작 꺼줘", "off"), ("제스처 시작", "on"),
    ("패널 제자리로", "reset"), ("패널 위치 초기화해 줘", "reset"),
    ("손동작이 뭐야", None), ("손동작 켜는 법 알려줘", None), ("화면 켜줘", None)])
def test_the_words(text, action):
    assert server._hands_command(text) == action
