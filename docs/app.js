import * as api from "./api.js";

const app = document.getElementById("app");
const S = { me: null, name: "", state: null, rounds: [], slots: [], page: "lineup", who: null, round: null };

// ------------------------------------------------------------ small helpers

// Builds elements with text nodes only, so a team name can never inject HTML.
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid);
  return el;
}
const pts = (n) => Number(n).toFixed(2).replace(/\.?0+$/, "") || "0";
const when = (iso) => new Date(iso).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
const versus = (p) => (p.opponent ? `${p.at_home ? "vs" : "at"} ${p.opponent}` : "bye this round");
const marker = (n, label = `${n} times points`) => h("span", { class: `marker m${n}`, role: "img", "aria-label": label }, `${n}×`);

let toastTimer;
function toast(message) {
  document.querySelector(".toast")?.remove();
  document.body.append(h("p", { class: "toast", role: "status" }, message));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => document.querySelector(".toast")?.remove(), 3500);
}

// ------------------------------------------------------------ sign in

function showAuth(mode = "signin", keep = {}) {
  const creating = mode === "signup";
  const error = h("p", { class: "error", role: "alert", hidden: true });
  const button = h("button", { class: "primary" }, creating ? "Create login" : "Sign in");
  const field = (label, props) => h("label", {}, label, h("input", { required: true, ...props }));
  const form = h("form", {
    onsubmit: async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(form));
      button.disabled = true;
      error.hidden = true;
      try {
        S.me = creating
          ? await api.signUp(f.email.trim(), f.password, f.team.trim())
          : await api.signIn(f.email.trim(), f.password);
        await start();
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
        button.disabled = false;
      }
    },
  },
    creating && field("Team name", { name: "team", maxlength: 30, autocomplete: "off", value: keep.team }),
    field("Email", { name: "email", type: "email", autocomplete: "email", value: keep.email }),
    field("Password", { name: "password", type: "password", minlength: 6, autocomplete: creating ? "new-password" : "current-password" }),
    error, button,
    h("button", {
      type: "button", class: "link",
      onclick: () => showAuth(creating ? "signin" : "signup", { email: form.elements.email.value }),
    }, creating ? "I already have a login" : "New here? Create a login"));

  app.replaceChildren(h("main", { class: "auth" },
    h("h1", {}, "Playoff Challenge"),
    h("p", {}, "Pick eight AFC and eight NFC players for the playoffs. Keep one while his team keeps winning and his points grow every round."),
    h("div", { class: "ladder", "aria-hidden": "true" }, [1, 2, 3, 4].map((n) => marker(n))),
    form));
}

// ------------------------------------------------------------ page frame

async function start() {
  [S.name, S.state, S.rounds, S.slots] = await Promise.all([
    api.teamName(S.me.id), api.poolState(), api.rounds(), api.slots(),
  ]);
  S.page = "lineup";
  S.who = null;
  S.round = S.state.round;
  await render();
}

function frame(...content) {
  const tab = (page, label) => h("button", {
    "aria-current": S.page === page && !S.who ? "page" : null,
    onclick: () => go({ page, who: null, round: S.state.round }),
  }, label);
  app.replaceChildren(
    h("header", {},
      h("strong", {}, "Playoff Challenge"),
      h("nav", {}, tab("lineup", "My lineup"), tab("standings", "Standings"))),
    h("main", {}, ...content));
}

async function go(change) {
  Object.assign(S, change);
  await render();
  window.scrollTo(0, 0);
}

let drawing = 0;
async function render() {
  const mine = ++drawing;
  try {
    const content = S.page === "standings" && !S.who ? await standingsPage() : await lineupPage();
    if (mine === drawing) frame(...content);
  } catch (err) {
    if (mine !== drawing) return;
    frame(h("p", { class: "error", role: "alert" }, `Couldn't load this page: ${err.message}`),
      h("button", { class: "primary", onclick: render }, "Try again"));
  }
}

// ------------------------------------------------------------ lineup

function roundTabs() {
  return h("div", { class: "rounds", role: "group", "aria-label": "Round" },
    S.rounds.map((r) => h("button", {
      "aria-pressed": String(r.round === S.round),
      disabled: r.round > S.state.round,
      onclick: () => go({ round: r.round }),
    }, h("b", {}, r.round), h("span", {}, r.name))));
}

async function lineupPage() {
  const own = !S.who;
  const user = S.who ?? { id: S.me.id, name: S.name };
  const picks = await api.lineup(user.id, S.round);
  const bySlot = new Map(picks.map((p) => [p.slot, p]));
  const total = picks.reduce((t, p) => t + Number(p.points), 0);
  const current = S.round === S.state.round;
  const editable = own && current && S.state.open;
  const missing = S.slots.length - picks.length;

  let note = null;
  if (own && current && !S.state.set) {
    note = S.state.round === 1
      ? "Picks open when the regular season ends and the playoff matchups are set."
      : "The next round opens once all of its matchups are set. Your surviving players are already carried over.";
  } else if (editable && missing) {
    note = `${missing} ${missing === 1 ? "spot" : "spots"} to fill. Each player locks at his own kickoff.`;
  } else if (!own && current && missing) {
    note = "Other people's picks show up when that player's game kicks off.";
  }

  return [
    h("div", { class: "title" },
      h("div", {},
        h("h1", {}, user.name),
        own && h("button", { class: "link", onclick: renameTeam }, "Rename")),
      h("p", { class: "total" }, h("b", {}, pts(total)), " this round")),
    roundTabs(),
    note && h("p", { class: "note" }, note),
    [...new Set(S.slots.map((s) => s.conference))].map((conference) => [
      conference && h("h2", { class: "conference" }, conference),
      h("ul", { class: "lineup" }, S.slots.filter((s) => s.conference === conference)
        .map((slot) => row(slot, bySlot.get(slot.slot), editable, own || !current))),
    ]),
    own && rules(),
    own && h("button", { class: "link quiet", onclick: () => api.signOut().catch((e) => toast(e.message)) }, "Sign out"),
  ];
}

function gameText(p) {
  if (!p.opponent) return versus(p);
  if (p.status === "pre") return `${versus(p)}, ${when(p.kickoff)}`;
  if (p.status === "in") return `${versus(p)}, ${p.detail ?? "playing now"}`;
  const score = `${p.team_score}–${p.opponent_score}`;
  return `${versus(p)}, ${p.team_score > p.opponent_score ? "won" : "lost"} ${score}`;
}

function row(slot, p, editable, showEmpty) {
  const canEdit = editable && !p?.locked;
  const body = p
    ? [
      h("span", { class: "pos" }, slot.position),
      h("span", { class: "who" },
        h("b", {}, p.name), p.injury && h("em", {}, p.injury),
        h("small", {}, `${p.team}${p.opponent ? "" : ","} ${gameText(p)}`),
        p.line && h("small", { class: "line" }, p.line)),
      h("span", { class: "score" },
        marker(p.multiplier),
        h("span", {}, h("b", {}, pts(p.points)), p.multiplier > 1 && p.opponent && p.status !== "pre" && h("small", {}, `${pts(p.base)} × ${p.multiplier}`))),
    ]
    : [
      h("span", { class: "pos" }, slot.position),
      h("span", { class: "who empty" }, canEdit ? "Choose a player" : showEmpty ? "Empty" : "Not shown yet"),
    ];
  return h("li", { class: p?.status === "in" ? "live" : null },
    canEdit
      ? h("button", { class: "row", onclick: () => openPicker(slot, p) }, body)
      : h("div", { class: "row" }, body));
}

function rules() {
  const item = (name, text) => [h("dt", {}, name), h("dd", {}, text)];
  return h("details", { class: "rules" },
    h("summary", {}, "How scoring works"),
    h("p", {}, "A player scores 1× in his first round in your lineup, 2× in his second in a row, then 3× and 4×. Drop him or lose him and that starts over. A team with a first-round bye scores nothing that week, but the week still counts."),
    h("dl", {},
      item("Passing", "1 per 25 yards, 4 per TD, −2 per interception"),
      item("Rushing and receiving", "1 per 10 yards, 1 per catch, 6 per TD"),
      item("Other", "2 per 2-point conversion, 6 per return TD, −2 per fumble lost"),
      item("Kicker", "3 per field goal, 5 from 50+ yards, 1 per extra point"),
      item("Defense", "1 per sack; 2 per interception, fumble recovery, safety or blocked kick; 6 per TD"),
      item("Points allowed", "0: 10, 1–6: 7, 7–13: 4, 14–20: 1, 21–27: 0, 28–34: −1, 35+: −4")));
}

async function renameTeam() {
  const name = prompt("Team name (up to 30 characters)", S.name)?.trim();
  if (!name || name === S.name) return;
  try {
    await api.rename(S.me.id, name.slice(0, 30));
    S.name = name.slice(0, 30);
    await render();
  } catch (err) { toast(err.message); }
}

// ------------------------------------------------------------ player picker

async function openPicker(slot, current) {
  const list = h("ul", {}, h("li", { class: "loading" }, "Loading players…"));
  const search = h("input", { type: "search", placeholder: "Search by player or team", "aria-label": "Search players" });
  const close = () => dialog.close();
  const dialog = h("dialog", { class: "picker", onclose: () => dialog.remove(), onclick: (e) => e.target === dialog && close() },
    h("div", { class: "sheet" },
      h("div", { class: "head" }, h("h2", {}, `Choose ${slot.conference ? `an ${slot.conference}` : "a"} ${slot.position}`), h("button", { class: "link", onclick: close }, "Close")),
      current && h("p", { class: "note" },
        current.multiplier > 1 && marker(current.multiplier),
        h("span", {}, current.multiplier > 1
          ? `Swapping out ${current.name} gives up his ${current.multiplier}×. Whoever replaces him starts at 1×.`
          : `${current.name} has this spot now. Keep him next round and he scores 2×.`)),
      search, list,
      current && h("button", { class: "link danger", onclick: () => save(() => api.clearPick(slot.slot), `${current.name} removed`) }, `Remove ${current.name}`)));

  let saving = false;
  async function save(action, message) {
    if (saving) return;
    saving = true;
    try {
      await action();
      close();
      toast(message);
      S.state = await api.poolState();
      await render();
    } catch (err) {
      toast(err.message);
    } finally { saving = false; }
  }

  document.body.append(dialog);
  dialog.showModal();
  let players = [];
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const shown = players.filter((p) => !q || `${p.name} ${p.team}`.toLowerCase().includes(q));
    list.replaceChildren(...(shown.length ? shown.map((p) => h("li", {}, h("button", {
      disabled: p.locked,
      "aria-current": p.id === current?.player_id ? "true" : null,
      onclick: () => (p.id === current?.player_id ? close() : save(() => api.setPick(slot.slot, p.id), `${p.name} added`)),
    },
      h("span", { class: "team" }, p.team),
      h("span", { class: "who" }, h("b", {}, p.name), p.injury && h("em", {}, p.injury),
        h("small", {}, p.opponent ? `${versus(p)}, ${when(p.kickoff)}` : "Bye. Scores 2× next round if you keep him")),
      p.locked && h("span", { class: "locked" }, "Locked"))))
      : [h("li", { class: "loading" }, q ? "No player matches that search." : "No players at this position yet.")]));
  };
  search.addEventListener("input", draw);
  try {
    players = (await api.available(slot.position)).filter((p) => !slot.conference || p.conference === slot.conference);
    draw();
  } catch (err) {
    list.replaceChildren(h("li", { class: "error" }, `Couldn't load players: ${err.message}`));
  }
}

// ------------------------------------------------------------ standings

async function standingsPage() {
  const teams = await api.standings();
  let place = 0, last = null;
  return [
    h("div", { class: "title" }, h("h1", {}, "Standings")),
    h("table", { class: "standings" },
      h("thead", {}, h("tr", {}, h("th", {}, ""), h("th", {}, "Team"),
        S.rounds.map((r) => h("th", { class: "rd", abbr: r.name, title: r.name }, `R${r.round}`)), h("th", {}, "Total"))),
      h("tbody", {}, teams.map((t, i) => {
        if (t.total !== last) { place = i + 1; last = t.total; }
        return h("tr", { class: t.user_id === S.me.id ? "me" : null },
          h("td", {}, place),
          h("td", {}, h("button", {
            class: "link",
            onclick: () => t.user_id === S.me.id
              ? go({ page: "lineup", who: null, round: S.state.round })
              : go({ who: { id: t.user_id, name: t.team_name }, round: S.state.round }),
          }, t.team_name)),
          [1, 2, 3, 4].map((r) => h("td", { class: "rd" }, r > S.state.round ? "" : pts(t[`r${r}`]))),
          h("td", {}, h("b", {}, pts(t.total))));
      }))),
    h("p", { class: "note" }, "Tap a team to see its lineup."),
  ];
}

// ------------------------------------------------------------ go

// Scores change every couple of minutes during games, so refresh each minute
// while the page is visible and nobody is in the middle of choosing a player.
async function refresh() {
  if (!S.me || !S.state || document.hidden || document.querySelector("dialog")) return;
  try {
    const before = S.state.round;
    S.state = await api.poolState();
    if (S.round === before) S.round = S.state.round;
    const y = window.scrollY, open = document.querySelector("details.rules")?.open;
    await render();
    if (open) document.querySelector("details.rules")?.setAttribute("open", "");
    window.scrollTo(0, y);
  } catch { /* offline for a moment; the next refresh will catch up */ }
}

if (!api.configured) {
  app.replaceChildren(h("main", { class: "auth" }, h("h1", {}, "Playoff Challenge"),
    h("p", {}, "This site isn't connected to a database yet. Add your Supabase URL and publishable key to docs/config.js.")));
} else {
  api.onSignOut(() => { S.me = null; showAuth(); });
  setInterval(refresh, 60_000);
  document.addEventListener("visibilitychange", refresh);
  try {
    S.me = await api.currentUser();
    if (S.me) await start(); else showAuth();
  } catch {
    showAuth(); // saved login no longer works
  }
}
