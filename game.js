/* ============================================================
   CATerpillar — game.js
   ------------------------------------------------------------
   Grid-based Snake mechanics (Google-Snake style), themed as a
   CATerpillar that grows from a tiny kitten into a giant fluffy
   creature. Movement is locked to an invisible grid internally,
   but rendered with smooth interpolation so it never looks
   choppy.

   File is organized into clearly separated modules so future
   features (skins, power-ups, maps, sounds, multiplayer, etc.)
   can be added without rewriting existing logic:

     1. CONFIG        — all tunable numbers live here
     2. STORAGE        — localStorage helpers (high score)
     3. STATE           — single source of truth for game state
     4. GRID / CANVAS    — responsive canvas + grid sizing
     5. INPUT             — keyboard + swipe handling
     6. GROWTH              — baby -> giant scaling logic
     7. ENTITIES               — leaf spawning, grid-tick movement
     8. COLLISION                — wall / self collision checks
     9. UPDATE LOOP                — fixed-tick game logic
    10. RENDER                      — all canvas drawing
    11. UI                           — DOM/HUD/overlay wiring
    12. BOOTSTRAP                     — wires everything together
   ============================================================ */

(function () {
  "use strict";

  /* ============================================================
     1. CONFIG
     Centralized tunables. Adjust here, not scattered in logic.
     ============================================================ */
  const CONFIG = {
    grid: {
      cols: 22,              // logical grid width (cells)
      rows: 22                // logical grid height (cells)
    },
    movement: {
      // Grid-based movement: the head advances exactly one cell per
      // "tick". cellsPerSecond controls how many ticks happen per
      // second — i.e. how fast the CATerpillar crosses the grid.
      // Turns are only ever applied at a tick boundary (a grid
      // intersection), never mid-cell — exactly like classic Snake.
      cellsPerSecond: 7.7
    },
    growth: {
      babyScale: 0.65,        // starting overall size multiplier
      fullScale: 1.0,         // max overall size multiplier
      leavesToFullSize: 40,   // leaves eaten until full size is reached
      startingSegments: 3     // initial body length (not counting head)
    },
    colors: {
      grassA: "#4e9c3c",
      grassB: "#47923a",
      leaf: "#8CFF6B",
      leafVein: "#5FCB45",

      /* Gray tabby fur palette */
      furBase: "#b7b3a9",
      furBaseShade: "#aaa69b",
      furStripeDark: "#5d574e",
      furStripeMid: "#83796c",
      furFluffLight: "#d2cec3",
      pawWhite: "#f5f2ea",
      pawShade: "#e6e2d7",

      catHead: "#b7b3a9",
      catEar: "#9d988c",
      catEarInner: "#e3c3c3",
      muzzleWhite: "#f0ede3",

      eyeWhite: "#fdfdfa",
      eyeIris: "#3c3530",
      eyePupil: "#171411",
      eyeShine: "rgba(255,255,255,0.92)",

      nose: "#d98e92",
      whisker: "rgba(55,50,45,0.55)",
      outline: "rgba(40,35,28,0.22)"
    },
    storageKeys: {
      highScore: "caterpillar_highScore_v1"
    }
  };

  /* ============================================================
     2. STORAGE
     Small wrapper so future features (settings, skins) can reuse
     the same pattern without touching game logic.
     ============================================================ */
  const Storage = {
    getHighScore() {
      const raw = localStorage.getItem(CONFIG.storageKeys.highScore);
      const val = parseInt(raw, 10);
      return Number.isFinite(val) ? val : 0;
    },
    setHighScore(value) {
      localStorage.setItem(CONFIG.storageKeys.highScore, String(value));
    }
  };

  /* ============================================================
     3. STATE
     Single mutable object holding everything about the current
     game session. Reset entirely on restart.

     Movement model (grid-based, Google-Snake style):
     - `path` is a history of GRID CELLS the head has occupied,
       most-recent first (path[0] is the current head cell).
     - Body segment `i` (1-indexed) always sits exactly on
       path[i] once a tick completes — i.e. the whole body
       follows the *exact same path* the head took, one cell
       per segment, with zero drift. This is what guarantees
       "body segments follow the exact path of the head".
     - `tickAccumulator` / `tickInterval` drive a 0..1 progress
       value `t` each frame. Every rendered position is
       lerp(path[i+1], path[i], t) in pixel space — so although
       the simulation only "moves" once per tick, the screen
       glides continuously at 60 FPS with no snapping.
     ============================================================ */
  const State = {
    running: false,          // true while actively playing
    gameOver: false,
    score: 0,
    highScore: Storage.getHighScore(),

    path: [],                 // grid cells, index 0 = current head cell
    segmentsCount: CONFIG.growth.startingSegments,

    direction: { x: 1, y: 0 },     // current locked grid direction
    prevDirection: { x: 1, y: 0 }, // direction during the previous tick (for smooth head turn-in)
    queuedDirection: null,         // buffered input, applied at next tick boundary

    tickAccumulator: 0,    // ms accumulated since the last grid tick
    tickIntervalMs: 1000 / CONFIG.movement.cellsPerSecond,

    leafCell: { x: 0, y: 0 }, // grid cell

    // snake: rendering-only array of interpolated PIXEL positions,
    // rebuilt every frame from `path` + the current tick progress.
    // index 0 = head. Kept so the Renderer can stay simple.
    snake: [],

    lastFrameTime: 0,

    // visual scale, smoothly interpolated each frame toward target
    currentScale: CONFIG.growth.babyScale
  };

  /* ============================================================
     4. GRID / CANVAS
     Handles responsive sizing so the game fills the viewport on
     any device while keeping a square grid.
     ============================================================ */
  const canvas = document.getElementById("gameCanvas");
  const ctx = canvas.getContext("2d");

  let cellSize = 0; // pixel size of one grid cell, recalculated on resize

  function resizeCanvas() {
    // Use the smaller viewport dimension so the grid stays square
    // and fully visible on both portrait phones and wide desktops.
    const wrap = document.getElementById("canvasWrap");
    const maxSize = Math.min(wrap.clientWidth, wrap.clientHeight);

    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.style.width = maxSize + "px";
    canvas.style.height = maxSize + "px";
    canvas.width = Math.floor(maxSize * dpr);
    canvas.height = Math.floor(maxSize * dpr);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    cellSize = maxSize / CONFIG.grid.cols;
  }

  window.addEventListener("resize", resizeCanvas);
  window.addEventListener("orientationchange", resizeCanvas);

  // Grid-cell <-> pixel helpers (cell center in pixel space).
  function cellToPixel(cell) {
    return { x: (cell.x + 0.5) * cellSize, y: (cell.y + 0.5) * cellSize };
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function lerpAngle(a, b, t) {
    let diff = b - a;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    return a + diff * t;
  }

  /* ============================================================
     5. INPUT
     Keyboard (arrows + WASD) and swipe gestures. Both write to
     State.queuedDirection — a single buffered grid direction
     that is only ever applied at the next tick boundary (grid
     intersection), never mid-cell. This is what makes turning
     feel instant/responsive (no input delay) while still being
     strictly grid-aligned.
     ============================================================ */
  const Input = {
    init() {
      window.addEventListener("keydown", this.handleKeyDown.bind(this));

      // Swipe detection
      let touchStartX = 0;
      let touchStartY = 0;
      const SWIPE_THRESHOLD = 24; // minimum px to register a swipe

      canvas.addEventListener("touchstart", (e) => {
        const t = e.changedTouches[0];
        touchStartX = t.clientX;
        touchStartY = t.clientY;
      }, { passive: true });

      canvas.addEventListener("touchend", (e) => {
        const t = e.changedTouches[0];
        const dx = t.clientX - touchStartX;
        const dy = t.clientY - touchStartY;

        if (Math.abs(dx) < SWIPE_THRESHOLD && Math.abs(dy) < SWIPE_THRESHOLD) {
          return; // too small to count as a swipe
        }

        if (Math.abs(dx) > Math.abs(dy)) {
          this.queueDirection(dx > 0 ? { x: 1, y: 0 } : { x: -1, y: 0 });
        } else {
          this.queueDirection(dy > 0 ? { x: 0, y: 1 } : { x: 0, y: -1 });
        }
      }, { passive: true });

      // Prevent the page from scrolling while swiping on the canvas
      document.addEventListener("touchmove", (e) => e.preventDefault(), { passive: false });
    },

    handleKeyDown(e) {
      const key = e.key.toLowerCase();
      const map = {
        arrowup: { x: 0, y: -1 }, w: { x: 0, y: -1 },
        arrowdown: { x: 0, y: 1 }, s: { x: 0, y: 1 },
        arrowleft: { x: -1, y: 0 }, a: { x: -1, y: 0 },
        arrowright: { x: 1, y: 0 }, d: { x: 1, y: 0 }
      };
      if (map[key]) {
        e.preventDefault();
        this.queueDirection(map[key]);
      }
    },

    queueDirection(dir) {
      // No diagonal movement is possible since every input maps to
      // one of the four axis-aligned grid vectors above.
      // Ignore a direct 180° reverse once the body is long enough
      // to matter (matches classic Snake rules).
      const cur = State.direction;
      const isReverse = dir.x === -cur.x && dir.y === -cur.y;
      if (isReverse && State.segmentsCount > 0) return;

      // Buffer only the most recent valid input; it's consumed at
      // the next tick boundary so turns always land exactly on a
      // grid intersection.
      State.queuedDirection = dir;
    }
  };

  /* ============================================================
     6. GROWTH
     Maps "leaves eaten" to an overall visual scale, smoothly
     interpolated from a tiny kitten up to full giant size.
     ============================================================ */
  const Growth = {
    // Target scale based purely on score (a step function of leaves eaten).
    targetScaleForScore(score) {
      const { babyScale, fullScale, leavesToFullSize } = CONFIG.growth;
      const progress = Math.min(1, score / leavesToFullSize);
      // Ease-out curve so growth feels brisk early, settling near full size.
      const eased = 1 - Math.pow(1 - progress, 2);
      return babyScale + (fullScale - babyScale) * eased;
    },

    // Called every rendered frame to smoothly approach the target scale,
    // rather than snapping instantly when a leaf is eaten.
    update(dtMs) {
      const target = this.targetScaleForScore(State.score);
      const lerpSpeed = 0.004; // higher = snappier growth animation
      const t = Math.min(1, dtMs * lerpSpeed);
      State.currentScale += (target - State.currentScale) * t;
    }
  };

  /* ============================================================
     7. ENTITIES
     Snake initialization, grid-tick movement, and leaf spawning.
     ============================================================ */
  const Entities = {
    resetSnake() {
      const startCol = Math.floor(CONFIG.grid.cols / 2);
      const startRow = Math.floor(CONFIG.grid.rows / 2);

      State.segmentsCount = CONFIG.growth.startingSegments;
      State.direction = { x: 1, y: 0 };
      State.prevDirection = { x: 1, y: 0 };
      State.queuedDirection = null;
      State.tickAccumulator = 0;

      // Build the initial path trailing to the left of the head,
      // one path entry needed per body segment, plus one extra so
      // the tail segment always has a "previous cell" to interpolate
      // from.
      const neededLength = State.segmentsCount + 2;
      State.path = [];
      for (let i = 0; i < neededLength; i++) {
        State.path.push({ x: startCol - i, y: startRow });
      }

      State.snake = State.path.map(cellToPixel);
    },

    spawnLeaf() {
      // Pick a random cell within the play field, away from the
      // edges and not overlapping the snake — always grid-aligned.
      const margin = 1;
      const cols = CONFIG.grid.cols;
      const rows = CONFIG.grid.rows;

      let choice = null;
      for (let attempt = 0; attempt < 100; attempt++) {
        const candidate = {
          x: margin + Math.floor(Math.random() * (cols - margin * 2)),
          y: margin + Math.floor(Math.random() * (rows - margin * 2))
        };
        const occupied = State.path.some(
          (cell, i) => i <= State.segmentsCount && cell.x === candidate.x && cell.y === candidate.y
        );
        if (!occupied) {
          choice = candidate;
          break;
        }
      }

      State.leafCell = choice || { x: Math.floor(cols / 2), y: Math.floor(rows / 2) };
    },

    /**
     * Advances the grid simulation by exactly one cell. Called from
     * the fixed-tick loop in section 9, never on a per-pixel basis,
     * so the head only ever moves one grid cell at a time and turns
     * only ever occur at a grid intersection (the start of a tick).
     * Returns { ateLeaf, collided } for the caller to act on.
     */
    tick() {
      // Apply the buffered input, if any, exactly at this grid
      // intersection. Re-validate the reverse guard here too, in
      // case the body length changed since the input was queued.
      if (State.queuedDirection) {
        const dir = State.queuedDirection;
        const cur = State.direction;
        const isReverse = dir.x === -cur.x && dir.y === -cur.y;
        if (!isReverse || State.segmentsCount === 0) {
          State.direction = dir;
        }
        State.queuedDirection = null;
      }

      const head = State.path[0];
      const newHead = { x: head.x + State.direction.x, y: head.y + State.direction.y };

      const collided = Collision.checkWallCell(newHead) || Collision.checkSelfCell(newHead);

      // Advance the path history: newest cell at the front.
      State.path.unshift(newHead);

      const ateLeaf = newHead.x === State.leafCell.x && newHead.y === State.leafCell.y;
      if (ateLeaf) {
        State.segmentsCount += 1;
      }

      // Trim the path to exactly what's needed: head + segments + 1
      // spare cell so the last segment always has a "previous" cell
      // to interpolate from.
      const neededLength = State.segmentsCount + 2;
      if (State.path.length > neededLength) {
        State.path.length = neededLength;
      }

      return { ateLeaf, collided };
    }
  };

  /* ============================================================
     8. COLLISION
     Pure grid-cell checks — no pixel math, no special-casing for
     "segments near the head", since discrete cells can't overlap
     except on an actual collision.
     ============================================================ */
  const Collision = {
    checkWallCell(cell) {
      return (
        cell.x < 0 ||
        cell.y < 0 ||
        cell.x >= CONFIG.grid.cols ||
        cell.y >= CONFIG.grid.rows
      );
    },

    checkSelfCell(cell) {
      // Body occupies path[1..segmentsCount] *before* the new head
      // is unshifted in by tick(); checking against the current
      // path is therefore exactly "does the new head land on the
      // existing body".
      for (let i = 1; i <= State.segmentsCount && i < State.path.length; i++) {
        const seg = State.path[i];
        if (seg.x === cell.x && seg.y === cell.y) return true;
      }
      return false;
    }
  };

  /* ============================================================
     9. UPDATE LOOP
     Fixed-tick simulation (grid moves exactly one cell per tick)
     decoupled from rendering (which runs every animation frame).
     `State.tickAccumulator` carries leftover time between frames;
     `t = accumulator / tickIntervalMs` is the 0..1 interpolation
     progress used purely for drawing, so visuals stay buttery
     smooth at 60 FPS regardless of the (slower) tick rate.
     ============================================================ */
  function gameLoop(timestamp) {
    if (!State.lastFrameTime) State.lastFrameTime = timestamp;
    let dt = timestamp - State.lastFrameTime;
    State.lastFrameTime = timestamp;
    // Clamp dt so a dropped/backgrounded frame can't cause a huge jump.
    dt = Math.min(dt, 50);

    if (State.running) {
      State.tickIntervalMs = 1000 / CONFIG.movement.cellsPerSecond;
      State.tickAccumulator += dt;

      // Run as many discrete grid ticks as have elapsed. In normal
      // play this is 0 or 1 per frame; the while-loop just guards
      // against a long stall (e.g. tab backgrounded) without ever
      // skipping a grid cell.
      while (State.tickAccumulator >= State.tickIntervalMs) {
        State.tickAccumulator -= State.tickIntervalMs;
        State.prevDirection = State.direction;

        const { ateLeaf, collided } = Entities.tick();

        if (collided) {
          UI.triggerGameOver();
          break;
        } else if (ateLeaf) {
          State.score += 1;
          Entities.spawnLeaf();
          UI.updateScore();
        }
      }

      Growth.update(dt);
    } else {
      State.tickAccumulator = 0;
    }

    Renderer.buildInterpolatedSnake();
    Renderer.draw();
    requestAnimationFrame(gameLoop);
  }

  /* ============================================================
     10. RENDER
     Pure drawing — reads State, never mutates game logic.

     The body is rendered as one continuous "tube": a sequence of
     thick, round-capped/round-joined strokes through the
     interpolated segment centers. Because each piece's round cap
     fully covers the next piece's start, there are never gaps,
     visible seams, or empty space while turning — it reads as one
     long fluffy creature rather than separate beads.
     ============================================================ */
  const Renderer = {
    // Rebuilds State.snake (interpolated pixel positions, head
    // first) from the grid path + current tick progress. Pure
    // presentation — does not touch simulation state.
    buildInterpolatedSnake() {
      const t = State.running
        ? Math.min(1, State.tickAccumulator / State.tickIntervalMs)
        : 0;
      const count = State.segmentsCount + 1; // head + body
      const snake = new Array(count);

      for (let i = 0; i < count; i++) {
        const from = State.path[i + 1] || State.path[State.path.length - 1];
        const to = State.path[i] || from;
        const fromPx = cellToPixel(from);
        const toPx = cellToPixel(to);
        snake[i] = {
          x: lerp(fromPx.x, toPx.x, t),
          y: lerp(fromPx.y, toPx.y, t),
          // Per-point heading: the direction this exact point moved
          // during the current tick. Stays constant for the whole
          // tick, so it never jitters, and naturally differs around
          // a corner — which is what makes the tube visibly bend.
          angle: Math.atan2(toPx.y - fromPx.y, toPx.x - fromPx.x)
        };
      }

      State.snake = snake;
      State.headAngle = lerpAngle(
        Math.atan2(State.prevDirection.y, State.prevDirection.x),
        Math.atan2(State.direction.y, State.direction.x),
        t
      );
    },

    draw() {
      this.drawBackground();
      this.drawLeaf();
      this.drawSnake();
    },

    drawBackground() {
      for (let x = 0; x < CONFIG.grid.cols; x++) {
        for (let y = 0; y < CONFIG.grid.rows; y++) {
          const isAlt = (x + y) % 2 === 0;
          ctx.fillStyle = isAlt ? CONFIG.colors.grassA : CONFIG.colors.grassB;
          ctx.fillRect(x * cellSize, y * cellSize, cellSize, cellSize);
        }
      }
    },

    drawLeaf() {
      const { x: cx, y: cy } = cellToPixel(State.leafCell);
      const r = cellSize * 0.32;

      ctx.save();
      ctx.translate(cx, cy);

      ctx.fillStyle = CONFIG.colors.leaf;
      ctx.beginPath();
      ctx.ellipse(0, 0, r, r * 0.78, Math.PI / 4, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = CONFIG.colors.leafVein;
      ctx.lineWidth = Math.max(1, cellSize * 0.04);
      ctx.beginPath();
      ctx.moveTo(-r * 0.5, -r * 0.5 * 0.6);
      ctx.lineTo(r * 0.5, r * 0.5 * 0.6);
      ctx.stroke();

      ctx.restore();
    },

    // Diameter of the body tube at spine index i (0 = neck, just
    // behind the head; tapers slightly toward the tail).
    bodyDiameterAt(i, scale) {
      const taper = Math.max(0.72, 1 - i * 0.012);
      return cellSize * 0.84 * scale * taper;
    },

    drawSnake() {
      const scale = State.currentScale;
      const snake = State.snake; // [0]=head, [1..]=body, pixel + angle
      const bodyPoints = snake.slice(1); // exclude head, drawn separately

      if (bodyPoints.length > 0) {
        this.drawBodyTube(bodyPoints, snake[0], scale);
      }

      this.drawHead(snake[0], scale);
    },

    // Draws the continuous fluffy tube for the body, plus paws and
    // tabby stripes layered on top, all in one pass per consecutive
    // pair so nothing ever separates or shows a gap mid-turn.
    drawBodyTube(bodyPoints, head, scale) {
      // Anchor the tube to the head so there's zero gap at the neck.
      const points = [{ x: head.x, y: head.y, angle: bodyPoints[0].angle }].concat(bodyPoints);

      // --- Pass 1: outline (drawn slightly wider, underneath) ---
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = CONFIG.colors.outline;
      for (let i = 0; i < points.length - 1; i++) {
        const d = this.bodyDiameterAt(i, scale);
        const dNext = this.bodyDiameterAt(i + 1, scale);
        ctx.lineWidth = (d + dNext) / 2 + Math.max(1, cellSize * 0.05);
        ctx.beginPath();
        ctx.moveTo(points[i].x, points[i].y);
        ctx.lineTo(points[i + 1].x, points[i + 1].y);
        ctx.stroke();
      }

      // --- Pass 2: soft fluffy halo (wider still, low opacity) ---
      ctx.globalAlpha = 0.4;
      ctx.strokeStyle = CONFIG.colors.furFluffLight;
      for (let i = 0; i < points.length - 1; i++) {
        const d = this.bodyDiameterAt(i, scale);
        const dNext = this.bodyDiameterAt(i + 1, scale);
        ctx.lineWidth = (d + dNext) / 2 + Math.max(2, cellSize * 0.16);
        ctx.beginPath();
        ctx.moveTo(points[i].x, points[i].y);
        ctx.lineTo(points[i + 1].x, points[i + 1].y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // --- Pass 3: base fur fill — one continuous tube ---
      for (let i = 0; i < points.length - 1; i++) {
        const d = this.bodyDiameterAt(i, scale);
        const dNext = this.bodyDiameterAt(i + 1, scale);
        ctx.strokeStyle = i % 2 === 0 ? CONFIG.colors.furBase : CONFIG.colors.furBaseShade;
        ctx.lineWidth = (d + dNext) / 2;
        ctx.beginPath();
        ctx.moveTo(points[i].x, points[i].y);
        ctx.lineTo(points[i + 1].x, points[i + 1].y);
        ctx.stroke();
      }

      // --- Pass 4: paws — small white ellipses poking out the sides
      // of each body segment (skip the very first/neck point and the
      // last couple of tail points where it tapers thin). ---
      for (let i = 1; i < points.length - 1; i++) {
        const p = points[i];
        const d = this.bodyDiameterAt(i, scale);
        if (d < cellSize * 0.22) continue; // too thin near the tail tip
        const nx = -Math.sin(p.angle);
        const ny = Math.cos(p.angle);
        const pawR = d * 0.2;
        const pawOffset = d * 0.46;
        [-1, 1].forEach((side) => {
          const px = p.x + nx * pawOffset * side;
          const py = p.y + ny * pawOffset * side;
          ctx.fillStyle = CONFIG.colors.pawWhite;
          ctx.beginPath();
          ctx.ellipse(px, py, pawR * 1.05, pawR * 0.8, p.angle, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = CONFIG.colors.pawShade;
          ctx.beginPath();
          ctx.ellipse(px, py, pawR * 0.55, pawR * 0.4, p.angle, 0, Math.PI * 2);
          ctx.fill();
        });
      }

      // --- Pass 5: tabby stripes — short strokes centered on the
      // spine, perpendicular to the local body direction, narrower
      // than the body diameter so they never poke past the edge. ---
      ctx.lineCap = "round";
      for (let i = 1; i < points.length - 1; i += 1) {
        const p = points[i];
        const d = this.bodyDiameterAt(i, scale);
        if (d < cellSize * 0.2) continue;
        const nx = -Math.sin(p.angle);
        const ny = Math.cos(p.angle);
        const isMajor = i % 2 === 0;
        const len = d * (isMajor ? 0.78 : 0.5);
        ctx.strokeStyle = isMajor ? CONFIG.colors.furStripeDark : CONFIG.colors.furStripeMid;
        ctx.lineWidth = Math.max(1, d * (isMajor ? 0.16 : 0.1));
        ctx.beginPath();
        ctx.moveTo(p.x - nx * len * 0.5, p.y - ny * len * 0.5);
        ctx.lineTo(p.x + nx * len * 0.5, p.y + ny * len * 0.5);
        ctx.stroke();
      }
    },

    drawHead(headPt, scale) {
      const cx = headPt.x;
      const cy = headPt.y;
      const r = cellSize * 0.46 * scale;

      // Interpolated heading: glides smoothly from the previous tick's
      // direction to the current one across the tick, instead of
      // snapping 90° the instant a turn starts.
      const angle = State.headAngle !== undefined ? State.headAngle : headPt.angle;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(angle);

      // Soft fluffy halo behind the head
      ctx.fillStyle = CONFIG.colors.furFluffLight;
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      // Ears (drawn behind the head circle, offset "up" in local space)
      ctx.fillStyle = CONFIG.colors.catEar;
      this.drawEar(-r * 0.55, -r * 0.65, r * 0.46);
      this.drawEar(-r * 0.55, r * 0.65, r * 0.46);

      // Inner ears
      ctx.fillStyle = CONFIG.colors.catEarInner;
      this.drawEar(-r * 0.5, -r * 0.62, r * 0.22);
      this.drawEar(-r * 0.5, r * 0.62, r * 0.22);

      // Head base
      ctx.fillStyle = CONFIG.colors.catHead;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();

      // Tabby stripes on the head, clipped to the head circle
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.clip();
      ctx.strokeStyle = CONFIG.colors.furStripeDark;
      ctx.lineWidth = Math.max(1, r * 0.14);
      ctx.lineCap = "round";
      [-r * 0.5, -r * 0.15].forEach((off) => {
        ctx.beginPath();
        ctx.moveTo(-r * 0.9, off);
        ctx.lineTo(-r * 0.1, off - r * 0.1);
        ctx.stroke();
      });
      ctx.restore();

      ctx.strokeStyle = CONFIG.colors.outline;
      ctx.lineWidth = Math.max(1, cellSize * 0.018);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.stroke();

      // White muzzle patch toward the front of the face
      ctx.fillStyle = CONFIG.colors.muzzleWhite;
      ctx.beginPath();
      ctx.ellipse(r * 0.42, 0, r * 0.5, r * 0.62, 0, 0, Math.PI * 2);
      ctx.fill();

      // Eyes — oversized and glossy, like the reference kitten.
      const eyeOffsetX = r * 0.28;
      const eyeOffsetY = r * 0.36;
      const eyeR = r * 0.34;

      [-1, 1].forEach((side) => {
        const ex = eyeOffsetX * 0.55;
        const ey = side * eyeOffsetY;

        // White
        ctx.fillStyle = CONFIG.colors.eyeWhite;
        ctx.beginPath();
        ctx.ellipse(ex, ey, eyeR, eyeR * 1.08, 0, 0, Math.PI * 2);
        ctx.fill();

        // Iris
        ctx.fillStyle = CONFIG.colors.eyeIris;
        ctx.beginPath();
        ctx.arc(ex + eyeR * 0.12, ey, eyeR * 0.78, 0, Math.PI * 2);
        ctx.fill();

        // Pupil
        ctx.fillStyle = CONFIG.colors.eyePupil;
        ctx.beginPath();
        ctx.arc(ex + eyeR * 0.22, ey, eyeR * 0.46, 0, Math.PI * 2);
        ctx.fill();

        // Glossy highlight
        ctx.fillStyle = CONFIG.colors.eyeShine;
        ctx.beginPath();
        ctx.arc(ex - eyeR * 0.18, ey - eyeR * 0.32, eyeR * 0.22, 0, Math.PI * 2);
        ctx.fill();

        // Thin outline so the eye reads crisply against the fur
        ctx.strokeStyle = CONFIG.colors.outline;
        ctx.lineWidth = Math.max(1, cellSize * 0.012);
        ctx.beginPath();
        ctx.ellipse(ex, ey, eyeR, eyeR * 1.08, 0, 0, Math.PI * 2);
        ctx.stroke();
      });

      // Nose
      ctx.fillStyle = CONFIG.colors.nose;
      ctx.beginPath();
      ctx.moveTo(r * 0.62, -r * 0.07);
      ctx.lineTo(r * 0.62, r * 0.07);
      ctx.lineTo(r * 0.76, 0);
      ctx.closePath();
      ctx.fill();

      // Whiskers
      ctx.strokeStyle = CONFIG.colors.whisker;
      ctx.lineWidth = Math.max(1, cellSize * 0.022);
      [-1, 1].forEach((side) => {
        for (let w = 0; w < 2; w++) {
          ctx.beginPath();
          ctx.moveTo(r * 0.5, side * r * 0.22);
          ctx.lineTo(r * 0.95, side * (r * 0.22 + w * r * 0.16));
          ctx.stroke();
        }
      });

      ctx.restore();
    },

    drawEar(x, y, r) {
      ctx.beginPath();
      ctx.moveTo(x, y - r);
      ctx.lineTo(x - r * 0.9, y + r * 0.6);
      ctx.lineTo(x + r * 0.9, y + r * 0.6);
      ctx.closePath();
      ctx.fill();
    }
  };

  /* ============================================================
     11. UI
     DOM wiring: HUD updates, start/game-over overlays, buttons.
     ============================================================ */
  const UI = {
    el: {},

    init() {
      this.el.scoreValue = document.getElementById("scoreValue");
      this.el.highScoreValue = document.getElementById("highScoreValue");
      this.el.finalScoreValue = document.getElementById("finalScoreValue");
      this.el.finalHighScoreValue = document.getElementById("finalHighScoreValue");
      this.el.startScreen = document.getElementById("startScreen");
      this.el.gameOverScreen = document.getElementById("gameOverScreen");
      this.el.startBtn = document.getElementById("startBtn");
      this.el.restartBtn = document.getElementById("restartBtn");
      this.el.gameOverMessage = document.getElementById("gameOverMessage");

      this.el.startBtn.addEventListener("click", () => this.startGame());
      this.el.restartBtn.addEventListener("click", () => this.startGame());

      this.el.highScoreValue.textContent = State.highScore;
    },

    startGame() {
      // Reset all session state for a fresh run.
      State.score = 0;
      State.gameOver = false;
      State.currentScale = CONFIG.growth.babyScale;

      Entities.resetSnake();
      Entities.spawnLeaf();

      this.updateScore();
      this.el.startScreen.classList.add("hidden");
      this.el.gameOverScreen.classList.add("hidden");

      State.running = true;
    },

    triggerGameOver() {
      State.running = false;
      State.gameOver = true;

      if (State.score > State.highScore) {
        State.highScore = State.score;
        Storage.setHighScore(State.highScore);
      }

      this.el.finalScoreValue.textContent = State.score;
      this.el.finalHighScoreValue.textContent = State.highScore;
      this.el.highScoreValue.textContent = State.highScore;
      this.el.gameOverMessage.textContent =
        State.score >= CONFIG.growth.leavesToFullSize
          ? "Your CATerpillar grew into a giant! Nice run."
          : "Your CATerpillar ran out of road.";

      this.el.gameOverScreen.classList.remove("hidden");
    },

    updateScore() {
      this.el.scoreValue.textContent = State.score;
    }
  };

  /* ============================================================
     12. BOOTSTRAP
     ============================================================ */
  function init() {
    resizeCanvas();
    Input.init();
    UI.init();

    // Pre-populate a snake/leaf so the board isn't empty behind the
    // start screen, even though State.running stays false until Play.
    Entities.resetSnake();
    Entities.spawnLeaf();
    Renderer.buildInterpolatedSnake();

    requestAnimationFrame(gameLoop);
  }

  document.addEventListener("DOMContentLoaded", init);
})();
