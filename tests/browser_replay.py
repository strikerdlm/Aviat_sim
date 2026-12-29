"""Optional local smoke test. Start the Streamlit app on port 8821 with live AI disabled."""

import os

from playwright.sync_api import expect, sync_playwright

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        executable_path=os.getenv("CHROMIUM"), headless=True
    )
    page = browser.new_page(viewport={"width": 1440, "height": 1100})
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.route(
        "**/*",
        lambda route: (
            route.continue_()
            if route.request.url.startswith("http://127.0.0.1:8821/")
            else route.abort()
        ),
    )
    page.goto("http://127.0.0.1:8821")
    page.get_by_text("Instructor de vuelo / Replay instructor", exact=True).first.click(
        timeout=15000
    )
    frame = page.frame_locator('iframe[title*="flight_replay"]')
    expect(frame.locator("#deck")).to_be_visible(timeout=15000)
    assert not frame.locator("#voice").is_visible()
    frame.locator("#language").select_option("en")
    expect(frame.locator("h1")).to_have_text("Replay instructor")
    frame.locator("#zoom").select_option("30")
    frame.locator("#play").click()
    expect(frame.locator("#time")).not_to_have_text("20:16:32")
    frame.locator("#play").click()
    frame.locator("#search").fill("climb, climb")
    frame.locator(".transcript").filter(has_text="20:21:35").click()
    expect(frame.locator("#time")).to_have_text("20:21:35")
    frame.locator("#metric-tas").click()
    expect(frame.locator("#metric-tas")).to_have_attribute("data-axis", "0")
    frame.locator("#quiz").click()
    frame.locator("#choices button").first.click()
    expect(frame.locator("#score")).to_contain_text("/ 1")
    frame.locator("#debrief").click()
    expect(frame.locator("#summary")).to_be_visible()
    frame.locator("#noteText").fill("Review the final radio call")
    frame.locator("#note button").click()
    frame.locator("#prev").click()
    frame.locator("#saved .jump").click()
    expect(frame.locator("#time")).to_have_text("20:21:35")
    with page.expect_download(timeout=5000) as download:
        frame.locator("#export").click()
    assert "Review the final radio call" in download.value.path().read_text(
        encoding="utf8"
    )
    frame.locator("#prev").click()
    frame.locator("#pointA").click()
    frame.locator("#next").click()
    frame.locator("#pointB").click()
    frame.locator("#repeat").click()
    expect(frame.locator("#repeat")).to_have_attribute("aria-pressed", "true")
    frame.locator("#clear").click()
    frame.locator("#language").select_option("es")
    expect(frame.locator("h1")).to_have_text("Instructor de vuelo")
    for width in (1440, 400):
        page.set_viewport_size({"width": width, "height": 2100})
        deck = frame.locator("#deck")
        expect(deck).to_be_visible()
        assert deck.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
        frame.locator("#saved .jump").scroll_into_view_if_needed()
        if out := os.getenv("SCREENSHOT_DIR"):
            deck.screenshot(path=f"{out}/replay-{width}.png")
    assert not errors, errors
    browser.close()
    print("Replay browser checks passed")
