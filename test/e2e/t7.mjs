// The feedback form at /feedback.
import { chromium } from "playwright";
import { check, eq, done, slack, API, SHOTS } from "./lib.mjs";
const browser = await chromium.launch();
try {
  const errors = [];
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));

  await slack({ feedback: false, clear: true });
  await page.goto(`${API}/feedback`);
  await page.waitForSelector("#st-off:not([hidden])");
  check("no webhook on the server: the page says so and points at GitHub, with no form", await page.isHidden("#form") && /github\.com\/summit-ml\/commentlayer\/issues/.test(await page.getAttribute("#st-off a", "href")));

  await slack({ feedback: true, clear: true });
  await page.goto(`${API}/feedback?from=slack`);
  await page.waitForSelector("#form");
  await page.waitForTimeout(300);
  check("with one: the form shows", await page.isVisible("#message") && await page.isHidden("#st-off"));
  await page.click("#send");
  eq("empty: asked for a few words, nothing sent", [await page.textContent("#error"), (await slack()).sent.length], ["Write a few words first.", 0]);
  await page.fill("#message", "x".repeat(2001));
  check("over the limit: the counter turns", (await page.textContent("#count")) === "2,001 / 2,000" && await page.$eval("#count", (n) => n.classList.contains("is-over")));
  await page.click("#send");
  check("and it is refused before sending", /2,000 characters/.test(await page.textContent("#error")) && (await slack()).sent.length === 0);
  await page.fill("#message", "The pin <b>moved</b> when I resized.\nExpected it to stay.");
  await page.fill("#email", "nope");
  await page.click("#send");
  await page.waitForFunction(() => /email/.test(document.getElementById("error").textContent));
  check("a bad email is explained by the server's message", (await slack()).sent.length === 0);
  await page.fill("#email", "ann@example.com");
  await page.screenshot({ path: SHOTS + "70-feedback-form.png" });
  await page.click("#send");
  await page.waitForSelector("#st-sent:not([hidden])");
  const s = await slack();
  eq("sent once, to the operator's webhook", s.sent.map((m) => m.url), ["https://hooks.slack.com/services/T0OPS/B0OPS/feedback"]);
  eq("as text, with where it came from", [s.sent[0].blocks[0].text.text, s.sent[0].blocks[1].elements[0].text], [":speech_balloon: *CommentLayer feedback*\n> The pin &lt;b&gt;moved&lt;/b&gt; when I resized.\n> Expected it to stay.", "Reply to: ann@example.com · From: slack"]);
  check("the thank-you says a reply will go to the address", /reply to ann@example\.com/.test(await page.textContent("#st-sent")));
  await page.screenshot({ path: SHOTS + "71-feedback-sent.png" });

  // Slack down
  await page.goto(`${API}/feedback`);
  await slack({ status: 500 });
  await page.fill("#message", "will this arrive?");
  await page.click("#send");
  await page.waitForFunction(() => !document.getElementById("error").hidden);
  check("when it can't be delivered the person is told, keeps their text, and can retry", /didn't go through/.test(await page.textContent("#error")) && (await page.inputValue("#message")) === "will this arrive?" && !(await page.isDisabled("#send")));
  await slack({ status: 200 });

  // phone width
  const phone = await browser.newContext({ viewport: { width: 390, height: 800 } });
  const p = await phone.newPage();
  await p.goto(`${API}/feedback`);
  await p.waitForSelector("#form");
  check("fits a phone without sideways scrolling", await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await p.screenshot({ path: SHOTS + "72-feedback-phone.png" });
  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (e) { check("run completed", false, e.stack.split("\n").slice(0, 4).join(" / ")); } finally { await slack({ feedback: false, clear: true, status: 200 }); await browser.close(); }
done();
