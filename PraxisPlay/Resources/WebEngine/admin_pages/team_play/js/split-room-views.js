/**
 * Praxis Play Team Edition, game two: Split the Room. Pure renderers for the phone, the projector and the
 * console, plus the tree geometry.
 *
 * Rules this file keeps (plan: lovely-imagining-frog.md, F2):
 *   - pure: data in, strings or numbers out; no fetch, no socket, no DOM lookups
 *   - every string from the server goes through TeamPlayViews.esc before it becomes HTML
 *   - colours come from the server (`colour` on every tree node and on `me.split`); this file only derives an
 *     ink (text colour) and a ring from a hex, and never invents a palette
 *   - path letters (Y·N·Y) are printed everywhere a colour appears, so colour is never the only signal
 *   - projector renderers (`proj*`, `layoutTree`, `treeSvg`) never read `players`, `host.members`,
 *     `host.standings` or any `name`: the projector shows counts and paths only
 *
 * Markup is scoped by the containers the pages (and the screen book) provide: `.sr-phone`, `.sr-proj` and
 * `.sr-console`, styled by admin_pages/team_play/css/split-room.css.
 */
(function (root) {
  'use strict';

  var TPV = root.TeamPlayViews || (typeof require === 'function' ? require('./team-play-views.js') : null);
  var esc = TPV.esc;
  var formatClock = TPV.formatClock;

  var GAME = 'split_the_room';
  var REVEAL_STEPS = ['splits', 'winner', 'predictions', 'tree', 'standings'];
  var REVEAL_LABELS = {
    splits: 'How each group answered', winner: 'Which question each group keeps', predictions: 'Who called it',
    tree: 'The tree grows', standings: 'Points so far',
  };
  var INK_LIGHT = '#ffffff';
  var INK_DARK = '#15181d';
  var INK_BLACK = '#000000';
  var LEAF_REASON = { alone: 'alone', unanimous: 'all agree', depth: 'last round' };
  var LEAF_SENTENCE = {
    alone: 'Nobody else in your group answered the way you did, so your group is just you.',
    unanimous: 'Everyone in your group answered both questions the same way, so nothing can split it.',
    depth: 'The game reached its last round.',
  };

  // ------------------------------------------------------------------ small helpers
  function qText(q) { return typeof q === 'string' ? q : (q && q.text) || ''; }
  function upper(k) { return String(k || '').toUpperCase(); }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function num(x) { return typeof x === 'number' && isFinite(x) ? x : 0; }
  function statsOf(s) { s = s || {}; return { yes: num(s.yes), no: num(s.no) }; }
  function matchOf(me) { return (me && me.session && me.session.match) || null; }
  function treeOf(h) { return (h && h.split && h.split.tree) || []; }
  function byPath(nodes) { var m = {}; (nodes || []).forEach(function (n) { m[n.path || ''] = n; }); return m; }

  /** 'YNY' → 'Y·N·Y'; the root is 'everyone'. */
  function pathLabel(path) {
    if (!path) return 'everyone';
    return String(path).split('').join('·');
  }
  function groupName(path) { return path ? 'Group ' + pathLabel(path) : 'Everyone'; }

  // ------------------------------------------------------------------ colour: ink and ring from a server hex
  function hexToRgb(hex) {
    var h = String(hex || '').replace('#', '').trim();
    if (h.length === 3) h = h.split('').map(function (c) { return c + c; }).join('');
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  function rgbToHex(rgb) {
    return '#' + rgb.map(function (v) { var s = Math.round(Math.max(0, Math.min(255, v))).toString(16); return s.length === 1 ? '0' + s : s; }).join('');
  }
  function luminance(hex) {
    var rgb = hexToRgb(hex);
    if (!rgb) return 0;
    var c = rgb.map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  /** WCAG contrast ratio between two hex colours. */
  function contrast(a, b) {
    var la = luminance(a), lb = luminance(b);
    var hi = Math.max(la, lb), lo = Math.min(la, lb);
    return (hi + 0.05) / (lo + 0.05);
  }
  /** Text colour on a node fill: white unless it falls under 4.5:1, then the site ink, then black (the
   *  mid-lightness band where neither white nor #15181d reaches 4.5 exists; black always does there). */
  function nodeInk(hex) {
    if (contrast(INK_LIGHT, hex) >= 4.5) return INK_LIGHT;
    if (contrast(INK_DARK, hex) >= 4.5) return INK_DARK;
    return contrast(INK_LIGHT, hex) >= contrast(INK_BLACK, hex) ? INK_LIGHT : INK_BLACK;
  }
  /** A ring around a node: the fill lifted toward white, so a node reads on the dark projector and on paper. */
  function nodeStroke(hex) {
    var rgb = hexToRgb(hex);
    if (!rgb) return '#c9d1da';
    return rgbToHex(rgb.map(function (v) { return v + (255 - v) * 0.45; }));
  }
  function colourOr(hex, fallback) { return hexToRgb(hex) ? hex : fallback; }

  // ------------------------------------------------------------------ screen resolution
  /** Which phone screen a `me` payload is on. */
  function screenFor(me) {
    var match = matchOf(me);
    if (!match) return 'join';
    var s = (me && me.split) || {};
    if (match.state === 'final') return 'final';
    if (s.spectator) return 'spectator';
    if (match.state === 'briefing') return 'lobby';
    if (match.state === 'round') {
      if (s.node && s.node.status === 'leaf') return 'leaf';
      if (!s.pair) return 'waiting';
      return (match.phase || s.phase) === 'answer' ? 'answer' : 'predict';
    }
    if (match.state === 'assessment') return 'assessment';
    return 'join';
  }

  /** Which projector screen a host view is on. */
  function projScreenFor(h) {
    var m = h && h.match;
    if (!m || h.status === 'waiting') return 'join';
    if (m.state === 'briefing') return 'lobby';
    if (m.state === 'round') return 'phase';
    if (m.state === 'assessment') return 'assessment';
    if (m.state === 'final') return 'final';
    return 'join';
  }

  function roundLabel(match) {
    if (!match) return '–';
    var phase = match.state === 'round' ? (match.phase || 'predict') : match.state === 'assessment' ? 'reveal' : match.state;
    return match.current_round + ' / ' + (match.max_depth || match.rounds_total) + ' · ' + phase;
  }

  function progressText(progress) {
    if (!progress) return '';
    var verb = progress.phase === 'answer' ? 'answered both' : 'locked a prediction';
    return num(progress.submitted) + ' of ' + num(progress.total) + ' ' + verb;
  }

  /** Groups the room counts: open groups still splitting, and finished leaves. */
  function treeCounts(tree) {
    var open = 0, leaves = 0;
    (tree || []).forEach(function (n) { if (n.status === 'open') open++; else if (n.status === 'leaf') leaves++; });
    return { open: open, leaves: leaves, groups: open + leaves };
  }

  /** The counts as they stood when `round` opened: this round's children do not exist yet, and every group the
   *  round resolved (split, or finished as all-agree) was still open. The projector shows these until its tree step. */
  function treeCountsBefore(tree, round) {
    var open = 0, leaves = 0;
    (tree || []).forEach(function (n) {
      if (n.path && num(n.created_round) >= round) return;
      if (n.split_round === round || n.status === 'open') open++;
      else if (n.status === 'leaf') leaves++;
    });
    return { open: open, leaves: leaves, groups: open + leaves };
  }

  /** The groups that were asked in a round: resolved in it (split or a unanimity leaf), or asked and left open. */
  function roundGroups(tree, round) {
    return (tree || []).filter(function (n) {
      if (n.split_round === round) return true;
      var asked = num((n.a || {}).yes) + num((n.a || {}).no) + num((n.b || {}).yes) + num((n.b || {}).no) > 0;
      return n.status === 'open' && asked && num(n.created_round) < round;
    }).sort(function (x, y) { return pathOrder(x.path, y.path); });
  }
  /** Tree order, left to right as the tree draws: a parent before its children, Y before N. */
  function pathOrder(a, b) {
    a = (a || '').replace(/Y/g, '0').replace(/N/g, '1'); b = (b || '').replace(/Y/g, '0').replace(/N/g, '1');
    return a < b ? -1 : a === b ? 0 : 1;
  }

  // ------------------------------------------------------------------ shared pieces
  /** A group pill: the server's colour, its derived ink, the path letters and the size. */
  function nodePill(node, opts) {
    opts = opts || {};
    if (!node) return '';
    var fill = colourOr(node.colour, '#4f5a68');
    var size = node.size !== undefined && node.size !== null ? '<span class="n">' + esc(plural(num(node.size), 'person', 'people')) + '</span>' : '';
    return '<span class="sr-pill' + (opts.big ? ' big' : '') + '" style="background:' + esc(fill) + ';color:' + esc(nodeInk(fill)) + ';border-color:' + esc(nodeStroke(fill)) + '">' +
      '<b>' + esc(opts.label || pathLabel(node.path)) + '</b>' + size + '</span>';
  }

  function scoringLine() {
    return '1 point for naming your group’s better splitter, +1 more if it lands within 60/40. Answers are never scored.';
  }

  function howItWorks(settings) {
    settings = settings || {};
    var p = settings.predict_s || 20, a = settings.answer_s || 20;
    return '<ol class="sr-how">' +
      '<li><b>Predict</b> (' + esc(p) + ' s): two yes/no questions. Which one splits your group closest to 50/50?</li>' +
      '<li><b>Answer</b> (' + esc(a) + ' s): answer both for yourself. Nobody sees your answers.</li>' +
      '<li><b>Split</b>: your group keeps the question nearer 50/50, and you move to its yes or no side.</li>' +
      '</ol>';
  }

  /** The clock line. The page ticks #clock and #meter; role=timer with aria-live off, because it sits inside a
   *  polite live region and changes twice a second. The phase opening is announced once by the page. */
  function clockLine(label, opts) {
    opts = opts || {};
    var pct = typeof opts.pct === 'number' ? Math.max(0, Math.min(100, opts.pct)) : 100;
    return '<div class="sr-clockline"><span>' + esc(label) + '</span><b id="clock" role="timer" aria-live="off" aria-label="Time left">' + esc(opts.clock || '--:--') + '</b></div>' +
      '<div class="sr-meter" aria-hidden="true"><i id="meter" style="width:' + pct + '%"></i></div>';
  }

  // ------------------------------------------------------------------ phone: building blocks
  /** The two prediction buttons. The accessible name is the letter plus the full question. */
  function renderPair(pair, prediction, opts) {
    opts = opts || {};
    if (!pair) return '';
    return '<div class="sr-pair" role="group" aria-label="Which question splits your group closer to 50/50?">' + ['a', 'b'].map(function (k) {
      var on = prediction === k;
      var text = qText(pair[k]);
      return '<button type="button" class="pick" data-pick="' + k + '" aria-pressed="' + (on ? 'true' : 'false') + '"' +
        ' aria-label="' + esc(upper(k) + ': ' + text) + '"' + (opts.disabled ? ' disabled' : '') + '>' +
        '<span class="k" aria-hidden="true">' + upper(k) + '</span><span class="t">' + esc(text) + '</span>' +
        '<span class="lock" aria-hidden="true">' + (on ? 'locked' : '') + '</span></button>';
    }).join('') + '</div>';
  }

  /** The pair as plain text (spectators, finished groups): no buttons. */
  function renderPairText(pair) {
    if (!pair) return '';
    return '<div class="sr-pair readonly">' + ['a', 'b'].map(function (k) {
      return '<div class="q"><span class="k" aria-hidden="true">' + upper(k) + '</span><span class="t"><span class="sr-only">' + upper(k) + ': </span>' + esc(qText(pair[k])) + '</span></div>';
    }).join('') + '</div>';
  }

  /** One question to answer: a fieldset whose legend is the question, and two toggles. */
  function renderYesNo(key, text, value, opts) {
    opts = opts || {};
    var k = esc(key);
    function btn(v, label) {
      var on = (v === 'yes' && value === true) || (v === 'no' && value === false);
      return '<button type="button" class="yn" data-q="' + k + '" data-v="' + v + '" aria-pressed="' + (on ? 'true' : 'false') + '"' + (opts.disabled ? ' disabled' : '') + '>' + label + '</button>';
    }
    return '<fieldset class="sr-yn" data-q="' + k + '"><legend><span class="k" aria-hidden="true">' + esc(upper(key)) + '</span><span class="sr-only">' + esc(upper(key)) + ': </span>' + esc(text) + '</legend>' +
      '<div class="row">' + btn('yes', 'Yes') + btn('no', 'No') + '</div></fieldset>';
  }

  /**
   * How a group answered both questions: per question a thin bar (yes | no) with the 50% mark and the 60/40 band,
   * direct count labels, and, once revealed, which question the group keeps.
   * `res` is a tree node or `me.split.assessment`: {a, b, winner, tie, coin, carried, within_band}.
   */
  function renderSplitBars(res, pair, opts) {
    opts = opts || {};
    res = res || {};
    var reveal = opts.reveal !== false;
    var rows = ['a', 'b'].map(function (k) {
      var s = statsOf(res[k]), n = s.yes + s.no;
      var pctYes = n ? Math.round(100 * s.yes / n) : 0;
      var kept = reveal && res.winner === k;
      var tag = kept ? '<span class="kept">' + (res.tie ? 'kept by coin' : 'kept') + '</span>' : '';
      var label = n ? s.yes + ' yes · ' + s.no + ' no' : 'no answers';
      return '<div class="sr-bar-row' + (kept ? ' is-kept' : '') + (reveal && res.winner && !kept ? ' is-dropped' : '') + '">' +
        '<div class="q"><span class="k" aria-hidden="true">' + upper(k) + '</span><span class="t">' + esc(qText(pair && pair[k])) + '</span>' + tag + '</div>' +
        '<div class="sr-bar" role="img" aria-label="' + esc(upper(k) + ': ' + label) + '">' +
          '<span class="band" aria-hidden="true"></span>' +
          segments(n, pctYes) +
          '<span class="mid" aria-hidden="true"></span></div>' +
        '<div class="lbl"><span>' + esc(label) + '</span>' + (n ? '<span class="pct">' + pctYes + '% yes</span>' : '') + '</div></div>';
    }).join('');
    var notes = '';
    if (reveal && res.tie && res.coin) notes += '<div class="coin" data-coin="' + esc(res.coin) + '"><span class="face" aria-hidden="true">' + esc(upper(res.coin)) + '</span>Both questions split this group equally well. The coin chose ' + esc(upper(res.coin)) + '.</div>';
    if (reveal && num(res.carried) > 0) notes += '<div class="note">' + esc(plural(num(res.carried), 'person', 'people')) + ' did not answer and went with the majority.</div>';
    if (reveal && !res.winner && res.leaf_reason === 'unanimous') notes += '<div class="note">Everyone answered both the same way: this group is finished.</div>';
    return '<div class="sr-bars">' + rows + notes + '</div>';
  }

  /** Yes and no as two thin segments with a 2 px gap; a unanimous side is one full segment. */
  function segments(n, pctYes) {
    if (!n) return '<span class="seg none"></span>';
    if (pctYes >= 100) return '<span class="seg y" style="width:100%"></span>';
    if (pctYes <= 0) return '<span class="seg n" style="width:100%"></span>';
    return '<span class="seg y" style="width:calc(' + pctYes + '% - 1px)"></span><span class="seg n" style="width:calc(' + (100 - pctYes) + '% - 1px)"></span>';
  }

  /** The player's own path, round by round: the winning question and their answer. */
  function renderMyPath(history, tree) {
    if (!history || !history.length) return '';
    var nodes = byPath(tree);
    return '<ol class="sr-path">' + history.map(function (h) {
      var node = nodes[h.node_path];
      var ans = h.my_answer === 'carried' ? 'no answer, went with the majority' : h.my_answer;
      return '<li><span class="r">R' + esc(h.round) + '</span><span class="t">' + esc(h.question) + ' <b>' + esc(ans) + '</b></span>' +
        (node ? nodePill(node, { label: pathLabel(h.node_path) }) : '<span class="sr-pill plain"><b>' + esc(pathLabel(h.node_path)) + '</b></span>') + '</li>';
    }).join('') + '</ol>';
  }

  function scoreLine(s) {
    if (!s || s.points === null || s.points === undefined) return '';
    return '<div class="sr-score"><b>' + esc(s.points) + '</b> ' + (s.points === 1 ? 'point' : 'points') +
      (s.rank ? ' · rank ' + esc(s.rank) + ' of ' + esc(s.players_ranked) : '') + '</div>';
  }

  /** The band at the top of the phone: fill, ink and words. Pages paint it; the book renders `phoneBarHtml`. */
  function phoneBar(me) {
    var s = (me && me.split) || {};
    var match = matchOf(me);
    var room = (me && me.session && me.session.room_code) || '';
    var node = s.node;
    // Until the projector reaches the tree step, the band keeps the group the player was in this round.
    if (s.assessment && s.assessment.node && revealStep(me) < 4) node = s.assessment.node;
    var fill, label;
    if (s.spectator) { fill = '#1b2330'; label = 'WATCHING'; }
    else if (node && node.path) { fill = colourOr(node.colour || s.colour, '#1b2330'); label = 'GROUP ' + pathLabel(node.path); }
    else if (me && me.team) { fill = colourOr(s.colour || me.team.colour, '#1b2330'); label = upper(String(me.team.name || me.team.key).split(' ')[0]); }
    else { fill = '#1b2330'; label = 'SPLIT THE ROOM'; }
    var right = match ? (match.state === 'final' ? 'Final' : 'Round ' + match.current_round + ' of ' + (match.max_depth || match.rounds_total)) : 'mktpraxis.com/play';
    return { fill: fill, ink: nodeInk(fill), label: label, room: room, right: right };
  }
  function phoneBarHtml(me) {
    var b = phoneBar(me);
    return '<header class="sr-band" style="background:' + esc(b.fill) + ';color:' + esc(b.ink) + '"><span><span class="team">' + esc(b.label) + '</span>' +
      (b.room ? ' · Room ' + esc(b.room) : '') + '</span><span>' + esc(b.right) + '</span></header>';
  }

  // ------------------------------------------------------------------ phone screens
  function phoneJoin(me) {
    var sess = (me && me.session) || {};
    var h = '<h2>You’re in, ' + esc(me && me.display_name) + '</h2>';
    h += '<div class="sr-card"><h3>Waiting for the host</h3><p>' + esc(plural(num(sess.player_count), 'person has', 'people have')) + ' joined. Teams are dealt when the game starts.</p>' +
      '<p class="sr-small">Keep this screen open. If your phone sleeps, come back and you’ll be put straight back here.</p></div>';
    h += '<div class="sr-card"><h3>Tonight: Split the Room</h3>' + howItWorks(sess.settings) + '</div>';
    return h;
  }

  function phoneLobby(me) {
    var s = me.split || {}, team = me.team;
    var h = '<h2>Split the Room</h2>';
    if (team) h += '<p>You start on <b>' + esc(team.name) + '</b>. After the first split your group is your team, with its own colour and a path like ' +
      '<span class="sr-pill plain"><b>Y·N</b></span>.</p>';
    h += '<div class="sr-card"><h3>Your group</h3>' + nodePill(s.node || { path: '', size: me.session && me.session.player_count, colour: s.colour }, { label: 'everyone', big: true }) + '</div>';
    h += '<div class="sr-card"><h3>Every round</h3>' + howItWorks(me.session && me.session.settings) + '</div>';
    h += '<p class="sr-tip">' + esc(scoringLine()) + ' The screen shows counts and paths, never names.</p>';
    h += '<p class="sr-small">Round 1 opens when the host is ready.</p>';
    return h;
  }

  function phasePill(s) {
    return s.node ? '<div class="sr-mygroup"><span class="sr-small">Your group</span>' + nodePill(s.node) + '</div>' : '';
  }

  /** The player's own line under the prediction buttons; the page repaints it after a tap. */
  function pickStatusText(s) {
    s = s || {};
    return s.my_prediction ? 'Locked: ' + upper(s.my_prediction) + '. Tap the other one to change your mind.' : 'Tap one to lock it in.';
  }
  /** The player's own line under the yes/no toggles; the page repaints it after a tap. */
  function answerStatusText(s) {
    var ans = (s && s.my_answers) || {};
    var done = (ans.a === true || ans.a === false ? 1 : 0) + (ans.b === true || ans.b === false ? 1 : 0);
    return done === 2 ? 'Both answered. You can change either until the clock runs out.' : done + ' of 2 answered.';
  }

  function phonePredict(me, opts) {
    var s = me.split || {}, match = matchOf(me) || {};
    var h = clockLine('Round ' + match.current_round + ' of ' + (match.max_depth || match.rounds_total) + ' · Predict', opts);
    h += phasePill(s);
    h += '<h2>Which question splits your group of ' + esc(s.node ? s.node.size : '') + ' closest to 50/50?</h2>';
    h += renderPair(s.pair, s.my_prediction);
    h += '<p class="sr-status" id="pickStatus">' + esc(pickStatusText(s)) + '</p>';
    h += '<p class="sr-small">' + esc(scoringLine()) + '</p>';
    return h;
  }

  function phoneAnswer(me, opts) {
    var s = me.split || {}, match = matchOf(me) || {}, ans = s.my_answers || {};
    var h = clockLine('Round ' + match.current_round + ' of ' + (match.max_depth || match.rounds_total) + ' · Answer', opts);
    h += phasePill(s);
    h += '<h2>Answer both, for yourself</h2>';
    h += '<p class="sr-small">Nobody sees your answers; the screen shows counts only.' + (s.my_prediction ? ' You predicted ' + upper(s.my_prediction) + ' splits your group best.' : '') + '</p>';
    h += renderYesNo('a', qText(s.pair && s.pair.a), ans.a) + renderYesNo('b', qText(s.pair && s.pair.b), ans.b);
    h += '<p class="sr-status" id="answerStatus">' + esc(answerStatusText(s)) + '</p>';
    h += '<p class="sr-small">No answer? You go with your group’s majority on the question it keeps.</p>';
    return h;
  }

  /** How far the projector's reveal has gone, as the phone sees it. Outside assessment everything is revealed. */
  function revealStep(me) {
    var match = matchOf(me) || {};
    if (match.state !== 'assessment') return REVEAL_STEPS.length;
    return num(match.reveal_step);
  }

  /**
   * The round's result on the phone, paced by the projector so the phone never spoils the reveal:
   * steps 0–1 "watch the screen" (the pair and the player's own prediction); 2 the winner, the coin, and whether
   * the prediction was right; 3 the points this round and the running total; 4 the new group (the band changes
   * with it); a group that finished this round shows the finished-group screen from step 4.
   */
  function phoneAssessment(me) {
    var s = me.split || {}, a = s.assessment, match = matchOf(me) || {};
    if (!a) {
      if (s.node && s.node.status === 'leaf') return phoneLeaf(me);
      return '<div class="sr-card"><h2>Splitting the room…</h2><p>Your result appears here in a moment.</p></div>' + scoreLine(s);
    }
    var step = revealStep(me);
    var pair = s.pair;
    var group = a.node || s.node || {};
    var h = '<div class="sr-small">Round ' + esc(a.round || match.current_round) + ' result</div>';
    var predLine = a.my_prediction ? 'You predicted <b>' + upper(a.my_prediction) + '</b> would split your group closer to 50/50.' : 'You did not lock a prediction this round.';
    if (step < 2) {
      return h + '<h2>Watch the screen</h2><div class="sr-card"><h3>' + nodePill(group) + '</h3>' + renderPairText(pair) + '<p>' + predLine + '</p>' +
        '<p class="sr-small">The host is revealing how every group answered. Your result appears here as the screen shows it.</p></div>';
    }
    if (a.winner) h += '<h2>' + esc(groupName(group.path)) + ' kept ' + upper(a.winner) + (a.tie ? ' (coin flip)' : '') + '</h2>';
    else if (a.leaf_reason === 'unanimous') h += '<h2>' + esc(groupName(group.path)) + ' all agree</h2>';
    else h += '<h2>' + esc(groupName(group.path)) + ' did not split this round</h2>';
    h += '<div class="sr-card"><h3>' + nodePill(group) + '</h3>' + renderSplitBars(a, pair) + '</div>';
    // prediction: right or wrong from step 2, points from step 3
    if (a.my_prediction) {
      var verdict = !a.winner ? 'Neither question split your group, so no prediction scores.'
        : a.won ? (a.tie ? 'A tie, so both predictions score.' : 'You called it.')
        : 'Your group kept ' + upper(a.winner) + '.';
      var pts = '';
      if (step >= 3) {
        pts = a.won ? '<p>+1 for calling it' + (a.bonus ? ', +1 because it landed within 60/40' : '') + '.</p>' : '';
        pts += '<p class="pts">' + (a.points > 0 ? '+' : '') + esc(a.points) + ' this round</p>';
      }
      h += '<div class="sr-card sr-verdict ' + (a.won ? 'hit' : 'miss') + '"><h3>Your prediction: ' + upper(a.my_prediction) + '</h3><p>' + esc(verdict) + '</p>' + pts + '</div>';
    } else {
      h += '<div class="sr-card sr-verdict miss"><h3>No prediction this round</h3><p>Lock one next round: it is where the points are.</p></div>';
    }
    var finished = !a.moved_to && s.node && s.node.status === 'leaf';
    if (step < 4) {
      if (step >= 3) h += scoreLine(s);
      return h + '<p class="sr-small">' + (finished ? 'What happens to your group appears with the tree.' : 'Your new group appears with the tree.') + '</p>';
    }
    if (finished) return h + phoneLeaf(me, { afterRound: true });
    if (a.moved_to) {
      var mine = s.my_answers ? s.my_answers[a.winner] : null;
      var why = a.my_carried ? 'You did not answer ' + upper(a.winner) + ', so you went with your group’s majority.'
        : 'You answered ' + (mine ? 'yes' : 'no') + ' to ' + upper(a.winner) + '.';
      var others = num(a.moved_to.size) - 1;
      h += '<div class="sr-card"><h3>Where you go</h3><div class="sr-move">' + nodePill(group) + '<span class="arrow" aria-hidden="true">→</span>' + nodePill(a.moved_to, { big: true }) + '</div>' +
        '<p>' + esc(why) + ' ' + (others > 0 ? 'Your new group is you and ' + esc(plural(others, 'other', 'others')) + '.' : esc(LEAF_SENTENCE.alone) + ' You keep your points.') + '</p></div>';
    }
    h += scoreLine(s);
    return h;
  }

  /** A player whose group is a leaf. `afterRound`: shown under this round's result, so no pair card. */
  function phoneLeaf(me, opts) {
    opts = opts || {};
    var s = me.split || {}, node = s.node || {};
    var h = '<h2>Your group is finished</h2>';
    h += '<div class="sr-card"><h3>' + nodePill(node, { big: true }) + '</h3><p>' + esc(LEAF_SENTENCE[node.leaf_reason] || 'Your group is a leaf of the tree.') + ' You keep your path and your points.</p></div>';
    h += scoreLine(s);
    if (s.pair && !opts.afterRound) h += '<div class="sr-card"><h3>This round, for the groups still splitting</h3>' + renderPairText(s.pair) + '</div>';
    h += '<div class="sr-card"><h3>Your path</h3>' + renderMyPath(s.path_history, me.session && me.session.split && me.session.split.tree) + '</div>';
    return h;
  }

  function phoneWaiting(me) {
    var s = me.split || {};
    return '<div class="sr-card"><h2>Next pair on its way</h2><p>The host opens the next pair of questions in a moment.</p></div>' + phasePill(s) + scoreLine(s);
  }

  function phoneSpectator(me) {
    var s = me.split || {}, sess = me.session || {}, split = sess.split || {};
    var h = '<h2>You’re watching this one</h2>';
    h += '<p>You joined after the first split, so you can’t join a group mid-game. Follow the tree here and on the screen; the next game seats you from the start.</p>';
    if (s.pair) h += '<div class="sr-card"><h3>This round’s pair</h3>' + renderPairText(s.pair) + '</div>';
    var tree = split.tree || [];
    if (tree.length) h += '<div class="sr-card"><h3>The tree so far</h3>' + treeSvg(tree, { width: 300, height: 190, maxNodeW: 80, round: split.round_number, theme: 'light', compact: true }) +
      '<p class="sr-small">' + esc(plural(treeCounts(tree).open, 'group', 'groups')) + ' still splitting.</p></div>';
    return h;
  }

  function phoneFinal(me) {
    var s = me.split || {}, f = s.final, tree = me.session && me.session.split && me.session.split.tree;
    if (s.spectator || !f) {
      var h0 = '<h2>That’s the tree</h2><p>Thanks for watching. Next game, you’re in from the start.</p>';
      if (tree && tree.length) h0 += '<div class="sr-card">' + treeSvg(tree, { width: 300, height: 190, maxNodeW: 80, theme: 'light', compact: true }) + '</div>';
      return h0;
    }
    var node = byPath(tree)[f.path] || s.node || { path: f.path };
    var h = '<h2>Your leaf: ' + esc(pathLabel(f.path)) + '</h2>';
    h += '<div class="sr-card"><h3>' + nodePill(node, { big: true }) + '</h3><p>' + esc(LEAF_SENTENCE[f.leaf_reason] || '') + '</p></div>';
    h += scoreLine({ points: f.points, rank: f.rank, players_ranked: f.players_ranked });
    h += '<div class="sr-card"><h3>Why you ended up here</h3>' + renderMyPath(s.path_history, tree) +
      '<p class="sr-small">These answers are what your group has in common. That is what a leaf in a decision tree is: everyone who took the same path.</p></div>';
    return h;
  }

  var PHONE = {
    join: phoneJoin, lobby: phoneLobby, predict: phonePredict, answer: phoneAnswer, assessment: phoneAssessment,
    final: phoneFinal, spectator: phoneSpectator, leaf: phoneLeaf, waiting: phoneWaiting,
  };
  /** The phone's main content for whatever screen `me` is on. */
  function renderPhone(me, opts) { return (PHONE[screenFor(me)] || phoneJoin)(me, opts); }

  // ------------------------------------------------------------------ tree geometry (pure)
  /**
   * Lay a flat list of tree nodes out on a width × height box. Two passes, adapted from
   * apps/decisiontrees/classifier/tree_visualizer.js::calculateLayout: count each subtree's leaves, then give
   * every node a span of leaf slots and centre it there. Y child left, N child right. Deep and wide trees shrink
   * the pills, never the box: up to 64 leaves fit 1180 px.
   */
  function layoutTree(nodes, opts) {
    opts = opts || {};
    var W = opts.width || 1180, H = opts.height || 560;
    var padX = opts.padX !== undefined ? opts.padX : 4, padTop = opts.padTop !== undefined ? opts.padTop : 4;
    var minGap = opts.minGap !== undefined ? opts.minGap : 6, maxW = opts.maxNodeW || 150;
    var foot = opts.footRoom !== undefined ? opts.footRoom : 18;   // room under the deepest row for the leaf glyph
    var map = byPath(nodes);
    if (!map.hasOwnProperty('')) return { nodes: [], edges: [], width: W, height: H, leaves: 0, slotW: 0, nodeH: 0, levelH: 0 };
    function kids(p) { return ['Y', 'N'].map(function (c) { return p + c; }).filter(function (q) { return map.hasOwnProperty(q); }); }
    var leafCount = {};
    (function count(p) {
      var k = kids(p);
      leafCount[p] = k.length ? k.reduce(function (s, q) { return s + count(q); }, 0) : 1;
      return leafCount[p];
    })('');
    var L = leafCount[''];
    var maxDepth = 0;
    Object.keys(leafCount).forEach(function (p) { if (p.length > maxDepth) maxDepth = p.length; });
    var slotW = (W - 2 * padX) / L;
    var usableH = H - padTop - foot;
    var nodeH = opts.nodeH || Math.max(14, Math.min(48, Math.floor(usableH / (maxDepth + 1) * 0.55)));
    var levelH = maxDepth ? Math.min(opts.maxLevelH || 140, (usableH - nodeH) / maxDepth) : 0;
    var out = [], edges = [], pos = {};
    (function place(p, first) {
      var n = leafCount[p];
      var w = Math.max(2, Math.min(maxW, n * slotW - minGap));
      var cx = padX + (first + n / 2) * slotW;
      var y = padTop + p.length * levelH;
      var rec = { path: p, x: cx - w / 2, y: y, w: w, h: nodeH, cx: cx, depth: p.length, leaves: n, node: map[p] };
      pos[p] = rec;
      out.push(rec);
      var f = first;
      kids(p).forEach(function (q) { place(q, f); f += leafCount[q]; });
    })('', 0);
    out.forEach(function (r) {
      if (!r.path) return;
      var parent = pos[r.path.slice(0, -1)];
      edges.push({ from: parent.path, to: r.path, side: r.path.slice(-1), x1: parent.cx, y1: parent.y + parent.h, x2: r.cx, y2: r.y });
    });
    return { nodes: out, edges: edges, width: W, height: H, leaves: L, slotW: slotW, nodeH: nodeH, levelH: levelH, maxDepth: maxDepth };
  }

  /** What text fits inside a node pill of width `w` and height `h` (px). Returns {lines, size}. */
  function nodeText(node, w, h) {
    var size = w >= 110 ? 16 : w >= 60 ? 14 : 12;
    var cw = size * 0.62;                       // a generous average glyph width for system sans at this size
    var label = pathLabel(node && node.path);
    var count = String(num(node && node.size));
    var twoLines = (h || 40) >= size * 2 + 6;
    var people = w >= 110 ? count + ' ' + (count === '1' ? 'person' : 'people') : count;
    var fits = function (s) { return s.length * cw + 12 <= w; };
    if (twoLines && fits(label) && fits(people)) return { lines: [label, people], size: size };
    if (twoLines && fits(label) && fits(count)) return { lines: [label, count], size: size };
    if (fits(label + ' ' + count)) return { lines: [label + ' ' + count], size: size };
    if (fits(count)) return { lines: [count], size: size };
    return { lines: [], size: size };
  }

  function nodeTitle(n, roundsByNo) {
    var t = pathLabel(n.path) + ': ' + plural(num(n.size), 'person', 'people');
    if (n.status === 'split' && n.winner) {
      var r = roundsByNo && roundsByNo[n.split_round];
      var q = r ? qText(r[n.winner]) : '';
      var s = statsOf(n[n.winner]);
      t += '. Split on ' + upper(n.winner) + (q ? ' (' + q + ')' : '') + ', ' + s.yes + ' yes and ' + s.no + ' no' + (n.tie ? ', a tie the coin decided' : '');
      if (num(n.carried)) t += ', ' + n.carried + ' carried with the majority';
    } else if (n.status === 'leaf') {
      t += '. Finished: ' + (LEAF_REASON[n.leaf_reason] || 'leaf');
    } else if (n.status === 'open') {
      t += '. Still splitting';
    }
    return t + '.';
  }

  /**
   * The tree as an SVG string. `opts`: width, height, round (children created in it get `.new`), rounds
   * (h.split.rounds, for the titles), theme 'dark' (projector) | 'light' (phone), compact, maxNodeW.
   */
  function treeSvg(nodes, opts) {
    opts = opts || {};
    var lay = layoutTree(nodes, opts);
    var W = lay.width, H = lay.height;
    var roundsByNo = {};
    (opts.rounds || []).forEach(function (r) { roundsByNo[r.round] = r; });
    var rootSize = num(((byPath(nodes))[''] || {}).size) || 1;
    var counts = treeCounts(nodes);
    var aria = opts.ariaLabel || ('The class as a decision tree: ' + plural(lay.leaves, 'branch end', 'branch ends') + ', ' + plural(counts.open, 'group', 'groups') + ' still splitting, ' + plural(counts.leaves, 'finished group', 'finished groups') + '.');
    var nodeMap = byPath(nodes), layW = {};
    lay.nodes.forEach(function (r) { layW[r.path] = r.w; });
    var s = '<svg class="sr-tree ' + (opts.theme === 'light' ? 'light' : 'dark') + (opts.compact ? ' compact' : '') + '" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + esc(aria) + '">';
    s += '<g class="edges">';
    lay.edges.forEach(function (e) {
      var child = nodeMap[e.to] || {};
      var isNew = opts.round && child.created_round === opts.round;
      var sw = (1.5 + 5 * num(child.size) / rootSize).toFixed(1);
      var parent = nodeMap[e.from] || {};
      if (parent.status === 'split' && parent.winner && !opts.compact && (layW[e.from] || 0) >= 40) e = Object.assign({}, e, { y1: e.y1 + 18 });   // below the R·A caption
      var my = (e.y1 + e.y2) / 2;
      s += '<path class="edge ' + (e.side === 'Y' ? 'y' : 'n') + (isNew ? ' new' : '') + '" d="M' + r1(e.x1) + ' ' + r1(e.y1) + ' C' + r1(e.x1) + ' ' + r1(my) + ' ' + r1(e.x2) + ' ' + r1(my) + ' ' + r1(e.x2) + ' ' + r1(e.y2) + '" stroke-width="' + sw + '"/>';
    });
    s += '</g>';
    lay.nodes.forEach(function (r) {
      var n = r.node || {};
      var fill = colourOr(n.colour, '#4f5a68'), ink = nodeInk(fill);
      var cls = 'node ' + (n.status || 'open') + (opts.round && n.created_round === opts.round && r.path ? ' new' : '');
      var txt = nodeText(n, r.w, r.h);
      s += '<g class="' + cls + '" data-path="' + esc(r.path) + '" transform="translate(' + r1(r.x) + ' ' + r1(r.y) + ')"><title>' + esc(nodeTitle(n, roundsByNo)) + '</title><g class="body">';
      s += '<rect width="' + r1(r.w) + '" height="' + r1(r.h) + '" rx="' + r1(Math.min(r.h / 2, r.w / 2)) + '" fill="' + esc(fill) + '" stroke="' + esc(nodeStroke(fill)) + '"/>';
      var lh = txt.size * 1.15, top = r.h / 2 - (txt.lines.length - 1) * lh / 2;
      txt.lines.forEach(function (line, i) {
        s += '<text x="' + r1(r.w / 2) + '" y="' + r1(top + i * lh) + '" dy="0.35em" font-size="' + txt.size + '" fill="' + ink + '"' + (i === 0 && txt.lines.length > 1 ? ' class="b"' : '') + '>' + esc(line) + '</text>';
      });
      // Under a split node: which question split it, in which round. Under a leaf: the end cap and why.
      if (n.status === 'split' && n.winner && r.w >= 40 && !opts.compact) {
        s += '<text class="cap" x="' + r1(r.w / 2) + '" y="' + r1(r.h + 14) + '">R' + esc(n.split_round) + ' · ' + upper(n.winner) + (n.tie ? ' (coin)' : '') + (num(n.carried) ? ' · ' + esc(n.carried) + ' carried' : '') + '</text>';
      }
      if (n.status === 'leaf') {
        s += '<path class="leafcap" d="M' + r1(Math.max(1, r.w / 2 - 8)) + ' ' + r1(r.h + 4) + ' H' + r1(Math.min(r.w - 1, r.w / 2 + 8)) + '"/>';
        if (r.w >= 48 && !opts.compact && LEAF_REASON[n.leaf_reason]) s += '<text class="cap" x="' + r1(r.w / 2) + '" y="' + r1(r.h + 17) + '">' + esc(LEAF_REASON[n.leaf_reason]) + '</text>';
      }
      s += '</g></g>';
    });
    return s + '</svg>';
  }
  function r1(v) { return Math.round(v * 10) / 10; }

  // ------------------------------------------------------------------ projector screens
  // NEVER read players, host.members, host.standings or any name in here: the projector shows counts and paths.
  function projTop(title, sub) {
    return '<div class="sr-top"><span class="sr-title">' + title + '</span><span class="sr-sub">' + sub + '</span></div>';
  }
  function projFoot(left, right) {
    return '<div class="sr-foot"><span>' + left + '</span><span>' + right + '</span></div>';
  }
  function roundsOf(m) { return m ? (m.max_depth || m.rounds_total) : ''; }

  function projJoin(h, opts) {
    opts = opts || {};
    var join = String(opts.joinUrl || 'mktpraxis.com/play').replace(/^https?:\/\/(www\.)?/, '');
    return projTop('SPLIT THE ROOM', 'Join at ' + esc(join) + ' with the room code') +
      '<div class="sr-body"><div class="sr-joingrid"><div><div class="sr-code">' + esc(h.room_code) + '</div>' +
        '<div class="sr-sub center">' + esc(plural(num(h.player_count), 'person', 'people')) + ' joined</div></div>' +
        '<div class="sr-qrbox"><div class="sr-qr" id="qr" role="img" aria-label="QR code to the join page"></div><span class="sr-sub">Scan to join</span></div></div>' +
        '<ol class="sr-steps3"><li><b>Predict</b>Two yes/no questions. Which one splits your group closest to 50/50?</li><li><b>Answer</b>Answer both for yourself. Nobody sees your answers.</li><li><b>Split</b>Your group keeps the better splitter and moves to its yes or no side.</li></ol></div>' +
      projFoot('The screen shows counts and paths, never names.', 'Waiting for the host');
  }

  function projLobby(h) {
    var m = h.match || {}, tree = treeOf(h);
    var teams = (h.teams || []).map(function (t) { return '<span class="sr-team" style="--c:' + esc(colourOr(t.colour, '#4f5a68')) + '"><i aria-hidden="true"></i>' + esc(String(t.name || t.key).split(' ')[0]) + ' ' + esc(num(t.players)) + '</span>'; }).join('');
    return projTop('SPLIT THE ROOM', 'Round 1 of ' + esc(roundsOf(m)) + ' opens when the host is ready') +
      '<div class="sr-body"><div class="sr-lobby"><div class="sr-treebox small">' + treeSvg(tree, { width: 560, height: 120, maxNodeW: 260, nodeH: 72 }) + '</div>' +
        '<div><p class="sr-lead">Everyone starts as one group. Each round, every group splits on the question nearer 50/50.</p><div class="sr-teams">' + teams + '</div>' +
        '<p class="sr-sub">You start in your team’s colour. After the first split, your group is your team.</p></div></div>' +
        '<ol class="sr-steps3"><li><b>Predict</b>' + esc((h.settings && h.settings.predict_s) || 20) + ' seconds. Lock A or B: which splits your group closer to even?</li><li><b>Answer</b>' + esc((h.settings && h.settings.answer_s) || 20) + ' seconds. Answer both. No answer? You go with the majority.</li><li><b>Split</b>Groups of one, or groups who all agree, are finished. The rest split again.</li></ol></div>' +
      projFoot(esc(scoringLine()), 'Up to ' + esc(roundsOf(m)) + ' rounds');
  }

  function projPhase(h, opts) {
    opts = opts || {};
    var m = h.match || {}, split = h.split || {}, pair = split.pair || {};
    var phase = m.phase || split.phase || 'predict';
    var answer = phase === 'answer';
    var open = treeOf(h).filter(function (n) { return n.status === 'open'; }).sort(function (a, b) { return pathOrder(a.path, b.path); });
    var pct = typeof opts.pct === 'number' ? opts.pct : 100;
    return projTop('ROUND ' + esc(m.current_round) + ' OF ' + esc(roundsOf(m)) + ' · ' + (answer ? 'ANSWER' : 'PREDICT'), esc(pair.pool_label || '')) +
      '<div class="sr-body"><div class="sr-phase"><div class="sr-pairbig">' + ['a', 'b'].map(function (k) {
          return '<div class="q"><span class="k" aria-hidden="true">' + upper(k) + '</span><span class="t"><span class="sr-only">' + upper(k) + ': </span>' + esc(qText(pair[k])) + '</span></div>';
        }).join('') + '</div>' +
        '<div class="sr-side"><div class="sr-ring" id="ring" style="--pct:' + pct + '%" role="img" aria-label="time left"><b id="clock">' + esc(opts.clock || '--:--') + '</b></div>' +
        '<div class="sr-progress" id="progress">' + esc(progressText(split.progress)) + '</div></div></div>' +
        '<p class="sr-ask">' + (answer ? 'Answer both on your phone, for yourself. The screen shows counts, never names.' : 'Which question splits <b>your</b> group closest to 50/50? Lock A or B on your phone.') + '</p>' +
        '<div class="sr-treebox">' + treeSvg(treeOf(h), { width: 1180, height: 230, compact: true, maxNodeW: 140, ariaLabel: 'The tree so far: ' + plural(open.length, 'group', 'groups') + ' splitting this round.' }) + '</div></div>' +
      projFoot(answer ? 'No answer? You go with your group’s majority.' : esc(scoringLine()), answer ? 'Then the room splits' : 'Answers come next');
  }

  function stepPills(step) {
    return '<span class="sr-steps">' + REVEAL_STEPS.map(function (s, i) {
      return '<span class="' + (step >= i + 1 ? 'on' : '') + '">' + (i + 1) + ' ' + esc(s) + '</span>';
    }).join('') + '</span>';
  }

  function groupCard(n, pair, step, compact) {
    var result = '';
    if (step < 1) result = '<span class="sr-verdict-line wait">waiting for the reveal</span>';
    else if (step >= 2) {
      if (n.winner) result = '<span class="sr-verdict-line">keeps ' + upper(n.winner) + (n.tie ? ' · coin' : '') + (step >= 3 && n.within_band ? ' · <span class="band-ok">within 60/40 +1</span>' : '') + '</span>';
      else if (n.leaf_reason === 'unanimous') result = '<span class="sr-verdict-line">all agree · finished</span>';
      else result = '<span class="sr-verdict-line">no split this round</span>';
    }
    var head = '<div class="hd">' + nodePill(n) + result + '</div>';
    return '<div class="sr-group' + (compact ? ' compact' : '') + '" data-path="' + esc(n.path) + '">' + head + (step >= 1 ? renderSplitBars(n, compact ? null : pair, { reveal: step >= 2 }) : '') + '</div>';
  }

  function projAssessment(h, step) {
    var m = h.match || {}, split = h.split || {}, pair = split.pair || {}, tree = treeOf(h);
    if (step === undefined || step === null) step = num(m.reveal_step);
    var round = split.round_number || m.current_round;
    var groups = roundGroups(tree, round);
    var compact = groups.length > 8;
    var summary = (h.host && h.host.summary) || {};
    var body;
    if (step >= 5) {
      var hist = summary.points_histogram || [];
      var max = Math.max.apply(null, [1].concat(hist.map(function (x) { return num(x.players); })));
      body = '<div class="sr-standings"><h2>Points so far, without names</h2><p class="sr-sub">How many people have each total. Your own rank is on your phone.</p>' +
        '<div class="sr-hist">' + hist.map(function (x) {
          return '<div class="row"><span class="p">' + esc(plural(num(x.points), 'point', 'points')) + '</span><span class="bar"><i style="width:' + Math.round(100 * num(x.players) / max) + '%"></i></span><span class="c">' + esc(plural(num(x.players), 'person', 'people')) + '</span></div>';
        }).join('') + '</div></div>';
    } else if (step === 4) {
      body = '<div class="sr-treebox">' + treeSvg(tree, { width: 1180, height: 500, round: round, rounds: split.rounds }) + '</div>';
    } else {
      var lead = '';
      if (step >= 3 && summary.called_it !== undefined) {
        lead = '<div class="sr-called"><b>' + esc(summary.called_it) + '</b> of ' + esc(summary.predicted !== undefined ? summary.predicted : summary.of) + ' predictions named their group’s better splitter.' +
          ' <span class="sr-sub">A tie scores both. Inside 60/40 earns +1 more.</span></div>';
      }
      body = lead + '<div class="sr-groups n' + Math.min(groups.length, 9) + '">' + groups.map(function (n) { return groupCard(n, pair, step, compact); }).join('') + '</div>';
      if (compact && pair.a) body += '<p class="sr-sub">A: ' + esc(qText(pair.a)) + ' · B: ' + esc(qText(pair.b)) + '</p>';
    }
    // Before the tree step the footer must not spoil the split: it counts the groups as the round found them.
    var counts = step >= 4 ? treeCounts(tree) : treeCountsBefore(tree, round);
    return projTop('ROUND ' + esc(round) + ' · HOW THE ROOM SPLIT', stepPills(step)) +
      '<div class="sr-body">' + body + '</div>' +
      projFoot(esc(plural(counts.open, 'group', 'groups')) + ' still splitting · ' + esc(plural(counts.leaves, 'group', 'groups')) + ' finished',
        step >= 1 ? esc(REVEAL_LABELS[REVEAL_STEPS[Math.min(step, 5) - 1]]) : 'The host reveals one step at a time');
  }

  function projFinal(h) {
    var m = h.match || {}, split = h.split || {}, tree = treeOf(h);
    var counts = treeCounts(tree);
    var rootSize = num((byPath(tree)[''] || {}).size);
    var rounds = (split.rounds || []).map(function (r) {
      return '<li><span class="r">R' + esc(r.round) + '</span>A: ' + esc(qText(r.a)) + ' <span class="sep">·</span> B: ' + esc(qText(r.b)) + '</li>';
    }).join('');
    return projTop('THE TREE THE ROOM BUILT', esc(plural(rootSize, 'person', 'people')) + ' · ' + esc(plural(counts.leaves, 'leaf', 'leaves')) + ' · ' + esc(plural(num(m.current_round), 'round', 'rounds'))) +
      '<div class="sr-body"><div class="sr-treebox">' + treeSvg(tree, { width: 1180, height: 440, rounds: split.rounds }) + '</div>' +
        '<ol class="sr-rounds">' + rounds + '</ol></div>' +
      projFoot('Find your leaf on your phone: your path is what your group has in common.', 'Which question did you think would split the room, and didn’t?');
  }

  /** The projector's whole canvas content for a host view (redacted or not; names are never read). */
  function renderProjector(h, opts) {
    opts = opts || {};
    var screen = projScreenFor(h);
    if (screen === 'lobby') return projLobby(h, opts);
    if (screen === 'phase') return projPhase(h, opts);
    if (screen === 'assessment') return projAssessment(h, opts.step);
    if (screen === 'final') return projFinal(h, opts);
    return projJoin(h, opts);
  }

  // ------------------------------------------------------------------ console (instructor only: names allowed)
  function setupPreview(bank, settings) {
    bank = bank || {};
    settings = settings || bank.defaults || {};
    var chosen = settings.pools || (bank.pools || []).map(function (p) { return p.key; });
    var depth = num(settings.max_depth) || 4;
    var pools = (bank.pools || []).map(function (p) {
      var on = chosen.indexOf(p.key) >= 0;
      return '<li class="' + (on ? 'on' : 'off') + (p.retired ? ' retired' : '') + '"><b>' + esc(p.label) + '</b><span>' + esc(p.count) + ' questions · ' + esc(p.rating) + (p.retired ? ' · retired' : '') + (on ? '' : ' · not used') + '</span></li>';
    }).join('');
    return '<div class="case-preview sr-setup"><div class="case-preview__head"><strong>Split the Room</strong><span class="split">' + esc(bank.bank_id) + (bank.version ? ' · v' + esc(bank.version) : '') + '</span></div>' +
      '<p>Every round the whole room sees one pair of yes/no questions. Students predict which question splits their own group closest to 50/50 (' + esc(settings.predict_s || 20) + ' s), then answer both (' + esc(settings.answer_s || 20) + ' s); you reveal the split. Each group keeps its better splitter and divides.</p>' +
      '<p>Up to ' + esc(plural(depth, 'round', 'rounds')) + ', so at most ' + esc(Math.pow(2, depth)) + ' groups. Ends early when every group is finished.</p>' +
      '<ul class="sr-pools">' + pools + '</ul>' +
      '<p class="small muted">Pairs are drawn when each round opens. Students see counts and paths on the projector, never names; only your CSV export has names.</p></div>';
  }

  function predictionTally(list) {
    var a = 0, b = 0, none = 0;
    (list || []).forEach(function (p) { if (p.prediction === 'a') a++; else if (p.prediction === 'b') b++; else none++; });
    return { a: a, b: b, none: none };
  }

  /** Members grouped by the group they were in THIS round (in assessment the server keys them by their new path). */
  function membersByRoundGroup(h) {
    var members = (h.host && h.host.members) || {}, tree = byPath(treeOf(h));
    var round = (h.split && h.split.round_number) || (h.match && h.match.current_round);
    var out = {};
    Object.keys(members).forEach(function (p) {
      var node = tree[p];
      var g = node && p && node.created_round === round && h.match && h.match.state !== 'round' ? p.slice(0, -1) : p;
      out[g] = (out[g] || []).concat(members[p].map(function (x) { return Object.assign({ now: p }, x); }));
    });
    return out;
  }

  function consoleControls(h) {
    var m = h.match, ended = h.status === 'completed';
    var hs = h.host || {}, settings = hs.settings || {};
    var n = num(h.player_count);
    if (!m) {
      return '<div class="panel-header"><h2>Start gate</h2></div><div class="gate">' +
        '<div class="row"><span>Players</span><span class="pill ' + (n >= 4 ? 'dark' : 'warn') + '">' + esc(n) + ' joined · 4 minimum, 16+ is better</span></div>' +
        '<div class="row"><span>Rounds</span><span class="split">up to ' + esc(settings.max_depth || 4) + ' · predict ' + esc(settings.predict_s || 20) + ' s · answer ' + esc(settings.answer_s || 20) + ' s</span></div>' +
        '<div class="row"><span>Late joiners</span><span class="split">seated until the first split, then they watch</span></div></div>' +
        '<div class="control-buttons"><button class="btn btn-primary" data-act="start"' + (n >= 4 ? '' : ' disabled') + '>Start: everyone in one group</button></div>';
    }
    var head = '<div class="panel-header"><h2>Round ' + esc(m.current_round) + ' of ' + esc(roundsOf(m)) + ' · ' + esc(m.state === 'round' ? (m.phase || 'predict') : m.state) + '</h2></div>';
    var split = h.split || {}, prog = split.progress;
    if (ended || m.state === 'final') {
      var top = (hs.standings || []).slice(0, 5).map(function (s) {
        return '<div class="row"><span>' + esc(s.rank) + '. ' + esc(s.name) + '</span><span class="split">' + esc(plural(num(s.points), 'pt', 'pts')) + ' · ' + esc(pathLabel(s.path)) + '</span></div>';
      }).join('');
      return head + '<div class="gate">' + top + '</div><div class="control-buttons"><button class="btn btn-primary" id="exportCsv" type="button">Download the class CSV (names, paths, points)</button></div>' +
        '<p class="small muted">Only this export carries names. Use it for participation; the points are a game, not a grade.</p>';
    }
    if (m.state === 'briefing') {
      return head + '<p class="small muted">Everyone is in one group. Open round 1 when the room is ready.</p>' +
        '<div class="control-buttons"><button class="btn btn-primary" data-act="round/start">▶️ Open round 1 predictions (' + esc(settings.predict_s || 20) + ' s)</button></div>';
    }
    if (m.state === 'round') {
      var answer = m.phase === 'answer';
      var pct = prog && prog.total ? Math.round(100 * num(prog.submitted) / num(prog.total)) : 0;
      return head + '<div class="sr-prog"><span id="phaseProgress">' + esc(progressText(prog)) + '</span><span class="sr-pbar" aria-hidden="true"><i style="width:' + pct + '%"></i></span></div>' +
        '<div class="control-buttons"><button class="btn btn-ghost" data-act="round/extend" data-body=\'{"seconds":10}\'>⏱️ Add 10 s</button>' +
        '<button class="btn btn-warning" data-act="round/end">' + (answer ? '⏹️ Close answers and split' : '⏩ Close predictions, open answers') + '</button></div>' +
        (split.pair ? '<p class="small muted">A: ' + esc(qText(split.pair.a)) + ' · B: ' + esc(qText(split.pair.b)) + '</p>' : '');
    }
    // assessment
    var step = num(m.reveal_step);
    var steps = '<h3>Reveal on the projector, one step at a time</h3><div class="steps">' + REVEAL_STEPS.map(function (s, i) {
      return '<button type="button" data-act="reveal" data-body=\'{"step":' + (i + 1) + '}\' class="' + (step >= i + 1 ? 'done' : '') + '">' + (i + 1) + ' · ' + esc(REVEAL_LABELS[s]) + '</button>';
    }).join('') + '</div>';
    var next = m.next_action === 'finish'
      ? '<button class="btn btn-primary" data-act="advance">🏁 Show the final tree</button>'
      : '<button class="btn btn-primary" data-act="advance">▶️ Open round ' + esc(num(m.current_round) + 1) + ' predictions</button>' +
        '<button class="btn btn-ghost" data-act="advance" data-body=\'{"finish":true}\' data-confirm="End the game now and show the final tree?">🏁 Finish now</button>';
    var dead = m.dead_round ? '<p class="pill warn">Nobody answered this round, so nothing split. Open the next pair or finish.</p>' : '';
    return head + dead + steps + talkingPoints(h) + '<div class="control-buttons">' + next + '</div>';
  }

  /** One line per group for the debrief: what the group predicted against what it kept. Host only. */
  function talkingPoints(h) {
    var tree = treeOf(h), round = (h.split && h.split.round_number) || (h.match && h.match.current_round);
    var by = membersByRoundGroup(h);
    var lines = roundGroups(tree, round).map(function (n) {
      var t = predictionTally(by[n.path]);
      var kept = n.winner ? 'kept ' + upper(n.winner) + (n.tie ? ' by coin' : '') : (n.leaf_reason === 'unanimous' ? 'all agree' : 'no split');
      return '<li><b>' + esc(pathLabel(n.path)) + '</b> predicted A ' + t.a + ' · B ' + t.b + (t.none ? ' · none ' + t.none : '') + '; ' + esc(kept) + '</li>';
    }).join('');
    return lines ? '<h3>Talking points</h3><ul class="sr-talk">' + lines + '</ul>' : '';
  }

  function memberRow(p, mode, winner) {
    var right = '';
    if (mode === 'predict') right = p.prediction ? upper(p.prediction) : '–';
    else if (mode === 'answer') right = 'A ' + yn(p.answers && p.answers.a) + ' · B ' + yn(p.answers && p.answers.b);
    else if (mode === 'result') {
      // No winner (the group all agreed, or nobody answered): nothing to call, so no tick or cross.
      var mark = !winner ? '' : (p.prediction === winner || winner === '*') ? ' ✓' : ' ✗';
      right = (p.prediction ? upper(p.prediction) + mark : 'no pick') + (p.now ? ' → ' + pathLabel(p.now) : '');
    }
    return '<li><span class="dot' + (p.connected ? ' on' : '') + '"></span>' + esc(p.name) + '<span class="small">' + esc(right) + '</span></li>';
  }
  function yn(v) { return v === true ? 'yes' : v === false ? 'no' : '–'; }

  function consoleBoards(h) {
    var m = h.match;
    if (!m || m.state === 'briefing') return '';
    var tree = treeOf(h), byP = byPath(tree);
    var by = membersByRoundGroup(h);
    var prog = {};
    ((h.split && h.split.progress && h.split.progress.nodes) || []).forEach(function (x) { prog[x.path] = x; });
    var groups, mode;
    if (m.state === 'round') { groups = tree.filter(function (n) { return n.status === 'open'; }); mode = m.phase === 'answer' ? 'answer' : 'predict'; }
    else if (m.state === 'assessment') { groups = roundGroups(tree, (h.split && h.split.round_number) || m.current_round); mode = 'result'; }
    else { groups = tree.filter(function (n) { return n.status === 'leaf'; }); mode = 'leaf'; }
    groups.sort(function (a, b) { return pathOrder(a.path, b.path); });
    return groups.map(function (n) {
      var list = (mode === 'leaf' ? (h.host && h.host.members && h.host.members[n.path]) : by[n.path]) || [];
      var p = prog[n.path];
      var sub = mode === 'predict' && p ? p.predicted + ' of ' + p.size + ' predicted'
        : mode === 'answer' && p ? p.answered + ' of ' + p.size + ' answered'
        : mode === 'result' ? (n.winner ? 'kept ' + upper(n.winner) + ' ' + statsOf(n[n.winner]).yes + '/' + statsOf(n[n.winner]).no + (n.tie ? ' · coin' : '') + (num(n.carried) ? ' · ' + n.carried + ' carried' : '') : (n.leaf_reason === 'unanimous' ? 'all agree' : 'no split'))
        : (LEAF_REASON[n.leaf_reason] || '');
      var winner = n.tie ? '*' : n.winner;
      var fill = colourOr(n.colour, '#4f5a68');
      return '<div class="panel board sr-board" style="border-top-color:' + esc(fill) + '" data-path="' + esc(n.path) + '"><div class="panel-header"><h2>' + nodePill(n) + '</h2><span class="player-count">' + esc(sub) + '</span></div>' +
        '<ul class="roster">' + list.map(function (x) { return memberRow(x, mode, winner); }).join('') + '</ul></div>';
    }).join('');
  }

  function consoleRoster(h) {
    var hs = h.host || {}, standings = hs.standings || [], waiting = hs.waiting_to_be_seated || [];
    var players = h.players || [];
    var html = '<div class="panel-header"><h2 id="playersHeading">Players</h2><span class="player-count">' + esc(players.length) + '</span></div>';
    if (!players.length) return html + '<p class="small muted">Nobody yet. Share the room code or the QR.</p>';
    if (!h.match || !standings.length) {
      return html + '<ul class="roster">' + players.map(function (p) { return '<li><span class="dot' + (p.connected ? ' on' : '') + '"></span>' + esc(p.name) + (p.connected ? '' : '<span class="small muted">dropped</span>') + '</li>'; }).join('') + '</ul>';
    }
    var groups = {};
    standings.forEach(function (s) { (groups[s.path] = groups[s.path] || []).push(s); });
    var nodes = byPath(treeOf(h));
    html += Object.keys(groups).sort(pathOrder).map(function (p) {
      var list = groups[p].slice().sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
      var node = nodes[p] || { path: p, colour: list[0].colour };
      return '<h3 class="sr-rgroup"><span class="sr-swatch" style="background:' + esc(colourOr(node.colour || list[0].colour, '#4f5a68')) + '"></span>' + esc(p ? pathLabel(p) : 'Everyone') + ' · ' + list.length + (node.status === 'leaf' ? ' · finished' : '') + '</h3>' +
        '<ul class="roster">' + list.map(function (s) {
          return '<li><span class="dot' + (s.connected ? ' on' : '') + '"></span>' + esc(s.name) + '<span class="small muted">' + esc(plural(num(s.points), 'pt', 'pts')) + (s.connected ? '' : ' · dropped') + '</span></li>';
        }).join('') + '</ul>';
    }).join('');
    if (waiting.length) html += '<h3>Watching (joined after the first split) · ' + waiting.length + '</h3><ul class="roster">' + waiting.map(function (p) { return '<li><span class="dot on"></span>' + esc(p.name) + '</li>'; }).join('') + '</ul>';
    return html;
  }

  /** The console's status cards for this game: groups still splitting and finished leaves replace Red/Blue. */
  function consoleCards(h) {
    var c = treeCounts(treeOf(h));
    return { groups: c.open, leaves: c.leaves, round: roundLabel(h.match), progress: progressText(h.split && h.split.progress) };
  }

  var SplitRoomViews = {
    GAME: GAME, REVEAL_STEPS: REVEAL_STEPS, REVEAL_LABELS: REVEAL_LABELS,
    screenFor: screenFor, projScreenFor: projScreenFor, revealStep: revealStep, roundLabel: roundLabel, progressText: progressText,
    treeCounts: treeCounts, treeCountsBefore: treeCountsBefore, roundGroups: roundGroups,
    pickStatusText: pickStatusText, answerStatusText: answerStatusText,
    nodeInk: nodeInk, nodeStroke: nodeStroke, contrast: contrast, pathLabel: pathLabel,
    nodePill: nodePill, clockLine: clockLine, phoneBar: phoneBar, phoneBarHtml: phoneBarHtml,
    renderPair: renderPair, renderPairText: renderPairText, renderYesNo: renderYesNo, renderSplitBars: renderSplitBars, renderMyPath: renderMyPath,
    phoneJoin: phoneJoin, phoneLobby: phoneLobby, phonePredict: phonePredict, phoneAnswer: phoneAnswer, phoneAssessment: phoneAssessment,
    phoneFinal: phoneFinal, phoneSpectator: phoneSpectator, phoneLeaf: phoneLeaf, phoneWaiting: phoneWaiting, renderPhone: renderPhone,
    layoutTree: layoutTree, nodeText: nodeText, treeSvg: treeSvg,
    projJoin: projJoin, projLobby: projLobby, projPhase: projPhase, projAssessment: projAssessment, projFinal: projFinal, renderProjector: renderProjector,
    setupPreview: setupPreview, consoleControls: consoleControls, consoleBoards: consoleBoards, consoleRoster: consoleRoster, consoleCards: consoleCards,
  };
  root.SplitRoomViews = SplitRoomViews;
  if (typeof module !== 'undefined' && module.exports) module.exports = SplitRoomViews;
})(typeof window !== 'undefined' ? window : globalThis);
