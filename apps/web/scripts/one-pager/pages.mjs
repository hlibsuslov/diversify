// The one-pager's three A4 pages as SVG, in CSS pixels (794 x 1123). Text is set line by line, so it never wraps by itself.

const [INK, MUTED, BLUE, SKY, GOLD] = ["#1f2328", "#59636e", "#1d4ed8", "#7c9ff2", "#d4a72c"];
const LEFT = 57;
const RIGHT = 737;

const esc = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
/** Lines of text, the first with its baseline at `y`. */
const text = (x, y, size, lines, { weight = 400, fill = INK, anchor = "start", step = size * 1.38, spacing = 0 } = {}) =>
  [lines]
    .flat()
    .map(
      (line, i) =>
        `<text x="${x}" y="${y + i * step}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}" letter-spacing="${spacing}">${esc(line)}</text>`,
    )
    .join("");
const box = (x, y, w, h, { fill = "#fff", stroke = "none", r = 14 } = {}) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${stroke === "none" ? 0 : 2}"/>`;
const heading = (y, s) => text(LEFT, y, 27, s, { weight: 700, spacing: -0.6 });
const small = (x, y, lines, more) => text(x, y, 14.5, lines, { fill: MUTED, step: 20, ...more });

/** A band from one box to the next, with its width kept. */
const band = (from, to, width, top, bottom, fill) => {
  const middle = (top + bottom) / 2;
  return `<path fill="${fill}" d="M${from} ${top}C${from} ${middle} ${to} ${middle} ${to} ${bottom}H${to + width}C${to + width} ${middle} ${from + width} ${middle} ${from + width} ${top}Z"/>`;
};

function howItWorks({ hello }) {
  const step = (n, y, title, lines) =>
    `<circle cx="${LEFT + 14}" cy="${y}" r="14" fill="${BLUE}"/>${text(LEFT + 14, y + 5, 15, String(n), { weight: 700, fill: "#fff", anchor: "middle" })}` +
    text(95, y + 6, 16.5, title, { weight: 700 }) +
    small(95, y + 29, lines, { size: 14 });
  const share = (x, w, stroke, percent, name, buys) =>
    box(x, 582, w, 128, { stroke }) +
    text(x + w / 2, 618, 25, percent, { weight: 700, anchor: "middle" }) +
    text(x + w / 2, 642, 14, name, { weight: 600, anchor: "middle", step: 18 }) +
    text(x + w / 2, 698, 14, buys, { fill: MUTED, anchor: "middle" });
  return [
    text(LEFT, 94, 52, "Diversify", { weight: 700, spacing: -2 }),
    `<image href="${hello}" x="632" y="28" width="122" height="122"/>`,
    text(LEFT, 142, 20, ["Send money to one address. It turns into your own basket", "of stocks and gold, then lands in your wallet."], { step: 28 }),
    `<rect x="352" y="274" width="300" height="86" fill="${BLUE}" fill-opacity=".15"/>`,
    box(352, 210, 300, 64, { stroke: BLUE }),
    text(502, 251, 27, "$100", { weight: 700, anchor: "middle" }),
    band(352, 262, 210, 432, 582, "#3160dc"),
    band(562, 529, 81, 432, 582, "#89a7f3"),
    band(643, 695, 9, 432, 582, GOLD),
    band(262, 352, 210, 710, 850, "#3160dc"),
    band(529, 562, 81, 710, 850, "#89a7f3"),
    band(695, 643, 9, 710, 850, GOLD),
    box(352, 360, 300, 72, { fill: BLUE }),
    text(502, 391, 18, "Strategy address", { weight: 700, fill: "#fff", anchor: "middle" }),
    text(502, 414, 13.5, "diversify sees the money arrive", { fill: "#fff", anchor: "middle" }),
    share(262, 210, BLUE, "70%", "Nike", "buys $70"),
    share(489, 161, SKY, "27%", ["NVIDIA, silver,", "S&P 500 index"], "buys $27"),
    share(665, 72, GOLD, "3%", "Gold", "buys $3"),
    box(352, 850, 300, 84, { fill: INK }),
    text(502, 886, 18.5, "Your cold wallet", { weight: 700, fill: "#fff", anchor: "middle" }),
    text(502, 912, 13.5, "you hold it, not an exchange", { fill: "#fff", anchor: "middle" }),
    step(1, 234, "You send", ["money to one address:", "weekly, monthly, yearly,", "whatever suits you"]),
    step(2, 388, "It triggers", ["right away or on the", "terms you set"]),
    step(3, 606, "It buys", ["your basket, split by", "your percentages, on", "blockchain exchanges"]),
    step(4, 874, "It delivers", ["to the wallet you", "trust most"]),
    small(LEFT, 1030, "The percentages are only an example. You choose the basket and the split."),
  ].join("");
}

/** Three ways to start a buy: arrows and bars are money coming in, a dot is a buy. */
function triggers() {
  const base = 460;
  const line = (x) => `<path d="M${x} ${base}h168" stroke="#c3cad3" stroke-width="2"/>`;
  const dot = (x) => `<circle cx="${x}" cy="${base}" r="7" fill="${BLUE}"/>`;
  const arrow = (x) => `<path d="M${x} 414v32m-5 -6l5 6l5 -6" stroke="${MUTED}" stroke-width="1.5" fill="none"/>`;
  const bar = (x, h, full) =>
    `<rect x="${x}" y="${base - h}" width="18" height="${h}" fill="${BLUE}" fill-opacity="${full ? 0.65 : [0, 0.25, 0.45][h > 20 ? 2 : 1]}"/>`;
  const [a, b, c] = [LEFT, 294, 531];
  return [
    line(a),
    [15, 40, 76, 92, 146].map((x) => arrow(a + x) + dot(a + x)).join(""),
    line(b),
    [12, 37, 75, 92, 146].map((x) => arrow(b + x)).join(""),
    [[37, 107, 161].map((x) => dot(b + x) + text(b + x, base + 26, 13, "Fri", { fill: MUTED, anchor: "middle" })).join("")],
    line(c),
    [bar(c, 12), bar(c + 27, 23), bar(c + 54, 36, true), bar(c + 88, 12), bar(c + 115, 23), bar(c + 142, 36, true)].join(""),
    `<path d="M${c} ${base - 37}h168" stroke="${INK}" stroke-width="1.5" stroke-dasharray="4 3"/>`,
    text(c + 4, base - 44, 13, "target", { fill: MUTED }),
    dot(c + 63) + dot(c + 151),
    text(a, 516, 16, "On every deposit", { weight: 600 }) + small(a, 538, ["It buys as soon as money", "arrives."]),
    text(b, 516, 16, "On a schedule", { weight: 600 }) + small(b, 538, ["Say, every Friday with", "whatever has built up."]),
    text(c, 516, 16, "At a set amount", { weight: 600 }) + small(c, 538, ["Say, every time the pot", "reaches $50."]),
  ].join("");
}

function tokensAndTiming() {
  const cents = Array.from({ length: 50 }, (_, i) => {
    const [x, y] = [LEFT + (i % 10) * 34.6, 686 + Math.floor(i / 10) * 34.6];
    const dark = i < 2;
    return (
      box(x, y, 30, 30, { fill: dark ? BLUE : "#e8effd", r: 5 }) +
      text(x + 15, y + 19, 11.5, "10¢", { weight: 600, fill: dark ? "#fff" : BLUE, anchor: "middle", spacing: -0.2 })
    );
  }).join("");
  const fact = (y, title, lines) => text(433, y, 22, title, { weight: 700, spacing: -0.3 }) + small(433, y + 24, lines);
  return [
    heading(76, "A stock in token form"),
    text(
      LEFT,
      108,
      15.5,
      [
        "Bitcoin’s volatility bothered me. After a conference in Switzerland I started digging into",
        "tokenized stocks: you can buy a few cents’ worth and keep them in your own wallet.",
      ],
      { step: 24 },
    ),
    `<circle cx="117" cy="213" r="46" fill="${BLUE}"/><circle cx="117" cy="213" r="38" fill="none" stroke="#fff" stroke-opacity=".6" stroke-width="1.5"/>`,
    text(117, 220, 20, "NKE", { weight: 700, fill: "#fff", anchor: "middle" }),
    text(181, 207, 23, "1 token", { weight: 700 }) + small(181, 232, ["lives on a blockchain,", "like bitcoin"], { step: 19 }),
    text(387, 228, 46, "≈", { weight: 700, fill: BLUE, anchor: "middle" }),
    box(434, 167, 74, 92, { stroke: INK, r: 8 }),
    text(471, 201, 15, "NIKE", { weight: 700, anchor: "middle" }),
    `<path d="M447 217h48M447 229h48M447 241h28" stroke="#c3cad3" stroke-width="3"/>`,
    text(543, 207, 23, "1 share", { weight: 700 }) + small(543, 232, ["in a real company,", "held by the token issuer"], { step: 19 }),
    heading(339, "You decide when it buys"),
    text(LEFT, 371, 15.5, "Arrows and bars: money coming in. Blue dot: a buy."),
    triggers(),
    heading(629, "My strategy: $5 a day"),
    text(LEFT, 661, 15.5, "This is DCA: buy a little, regularly, without trying to time the market."),
    cents,
    text(LEFT, 884, 13.5, ["$5 across 50 stocks at 2% each. The two dark", "squares: Anthropic and Google."], { fill: MUTED, step: 20 }),
    fact(708, "20, 50 or 60 stocks", ["in one basket. A slice too small to buy waits", "until it’s worth the fee."]),
    fact(793, "≈ $150 a month", "or about $1,800 a year invested."),
    fact(858, "About a cent a day", ["in Solana network fees: roughly 0.1 cent per", "buy, 5–10 buys a day."]),
  ].join("");
}

function aiAndPlace({ baskets, rest }) {
  return [
    heading(76, "Or just ask an AI"),
    text(LEFT, 108, 15.5, "Diversify connects to ChatGPT or Claude. From there it’s a normal chat:"),
    `<path d="M181 130H727a10 10 0 0 1 10 10V201H181a14 14 0 0 1 -14 -14V144a14 14 0 0 1 14 -14Z" fill="${BLUE}"/>`,
    text(
      185,
      160,
      15.5,
      ["Build me a basket: I want to buy Nike, NVIDIA and gold once a week. You", "pick the split. And give me the address to send money to."],
      { fill: "#fff", step: 22 },
    ),
    `<path d="M71 213H614a12 12 0 0 1 12 12V271a12 12 0 0 1 -12 12H57V227a14 14 0 0 1 14 -14Z" fill="#f4f6fa" stroke="#d8dee6"/>`,
    text(76, 242, 15.5, ["Done: the basket is ready and the strategy is set to buy weekly. Here’s", "your deposit address."], { step: 22 }),
    text(LEFT, 308, 13.5, "The AI can’t add a new payout address, turn on live trading or raise its own limit. Only you can.", { fill: MUTED }),
    heading(371, "Where it runs"),
    box(58, 392, 276, 172, { fill: "#e8effd", stroke: BLUE }),
    text(77, 428, 18, "The diversify engine", { weight: 700 }),
    `<image href="${rest}" x="250" y="486" width="80" height="80"/>`,
    small(77, 453, "runs on your own device:", { step: 20 }),
    text(77, 475, 14, ["a Raspberry Pi at home,", "a laptop or your server"], { step: 20 }),
    text(77, 533, 14, "Your keys never leave it", { weight: 600, fill: BLUE }),
    `<path d="M355 478h84m-9 -7l9 7l-9 7M364 471l-9 7l9 7" stroke="${BLUE}" stroke-width="2.5" fill="none"/>`,
    box(458, 392, 278, 172, { stroke: "#d8dee6" }),
    text(477, 428, 18, "Your phone", { weight: 700 }),
    small(477, 453, "the remote control:"),
    text(477, 481, 14, ["Telegram bot: portfolio,", "buys, a stop button"], { step: 20 }),
    text(477, 533, 14, "ChatGPT or Claude: chat"),
    heading(621, "What baskets look like"),
    `<image href="${baskets}" x="58" y="643" width="678" height="184.6"/>`,
    text(LEFT, 849, 13.5, "The diversify panel, with test data.", { fill: MUTED }),
    text(LEFT, 900, 16, "Free and open source", { weight: 600 }),
    text(LEFT, 926, 14.5, "I don’t make money from it. The code is on", { step: 21 }),
    `<text x="${LEFT}" y="947" font-size="14.5" fill="${INK}">GitHub: <a href="https://github.com/hlibsuslov/diversify"><tspan fill="${BLUE}" font-weight="600">hlibsuslov/diversify</tspan></a></text>`,
    text(413, 900, 16, "Keep in mind", { weight: 600 }),
    text(413, 926, 14.5, ["Stocks can fall, and every token depends on", "the company that issues it. Start in test mode:", "it’s on by default."], {
      step: 21,
    }),
  ].join("");
}

export function pages(pictures) {
  const all = [howItWorks, tokensAndTiming, aiAndPlace];
  return all.map(
    (draw, i) =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="794" height="1123" viewBox="0 0 794 1123">${draw(pictures)}${text(LEFT, 1090, 13, "Diversify", { fill: MUTED })}${text(RIGHT, 1090, 13, `${i + 1} / ${all.length}`, { fill: MUTED, anchor: "end" })}</svg>`,
  );
}
