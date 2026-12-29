"""Offline regression checks. Uses generated observations and a controlled clock."""

import os
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
FILES = {
    "/dashboard.html",
    "/dashboard.js",
    "/dashboard.css",
    "/replay/index.html",
    "/replay/style.css",
    "/replay/main.js",
    "/replay/copy.js",
    "/replay/engine.js",
    "/replay/realtime.js",
}
ROWS = [
    {"t": 28800 + i, "row": i + 2, "crew": "Crew", "words": f"Sample {i}", "alt": 10 * i, "vs": i}
    for i in range(41)
]


def offline(route):
    url = urlparse(route.request.url)
    if url.hostname == "localhost" and url.path in FILES:
        route.fulfill(path=ROOT / url.path[1:])
    elif url.hostname == "localhost" and url.path == "/Data.csv":
        route.fulfill(
            body="Local Hour,Local Minute,Local Second,Altitude Radar,Crew,Transcripts\n"
            + "\n".join(f"8,0,{i},{i * 10},Crew,<em>Sample {i}</em>" for i in range(len(ROWS)))
        )
    else:
        route.abort()


def dashboard(page):
    page.goto("http://localhost/dashboard.html")
    play = page.locator("#btn-play")
    expect(play).to_be_enabled()
    play.click()
    page.clock.run_for(1100)
    expect(page.locator("#time")).to_have_value("28801")
    page.locator("#speed").select_option("4")
    page.clock.run_for(1000)
    expect(page.locator("#clock")).to_have_text("08:00:05")
    play.click()
    page.clock.run_for(1000)
    expect(page.locator("#time")).to_have_attribute("aria-valuetext", "08:00:05")
    expect(page.locator("#transcript-list em")).to_have_count(0)
    expect(page.locator("#transcript-list")).to_contain_text("<em>Sample 5</em>")
    page.locator("#btn-stop").focus()
    page.keyboard.press("Space")
    expect(page.locator("#time")).to_have_value("28800")
    expect(play).to_have_accessible_name("Play")


def instructor(page):
    page.goto("http://localhost/replay/index.html")
    page.evaluate(
        """rows => window.postMessage({
            type: "streamlit:render", args: {rows, enabled: false}
        }, location.origin)""",
        ROWS,
    )
    chart = page.locator("#trend")
    chart.focus()
    page.keyboard.press("Home")
    page.keyboard.press("Shift+ArrowRight")
    expect(chart).to_have_attribute("aria-valuetext", "08:00:10")
    page.locator("#search").fill("sample")
    page.locator("#transcript button").nth(3).click()
    expect(page.locator("#transcript [aria-current=time]")).to_be_focused()
    page.clock.run_for(5000)
    page.locator("#play").click()
    page.clock.run_for(1100)
    expect(page.locator("#time")).to_have_text("08:00:04")
    expect(page.locator("#transcript [aria-current=time]")).to_contain_text("Sample 4")


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM"))
        for check in (dashboard, instructor):
            page = browser.new_page(viewport={"width": 375, "height": 800})
            errors = []
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            page.route("**/*", offline)
            page.clock.install(time=1_730_000_000)
            page.clock.pause_at(1_730_000_001)
            check(page)
            for width in (320, 768, 1366):
                page.set_viewport_size({"width": width, "height": 800})
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            assert not errors, errors
            page.close()
        browser.close()
    print("Offline dashboard and instructor playback passed")
