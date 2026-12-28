/*
 * ride-map.js — 走行シミュレーターの地図（地理院タイルの上に、線・印・バイクを描く小さな部品）。
 * ⚠️ Google の地図を使わないのは、鍵が 127.0.0.1:4317 でしか動かず、別の番号で立てたときに確かめられないため
 */
(function () {
  const TILE = 256, MIN = 5, MAX = 18.4;
  const mx = (lng) => (lng + 180) / 360;
  const my = (lat) => { const s = Math.sin(lat * Math.PI / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
  const lngOf = (x) => x * 360 - 180;
  const latOf = (y) => 90 - 360 * Math.atan(Math.exp((y - 0.5) * 2 * Math.PI)) / Math.PI;

  class RideMap {
    constructor(el) {
      this.el = el; this.canvas = document.createElement("canvas"); this.g = this.canvas.getContext("2d");
      el.append(this.canvas);
      this.center = { x: mx(139.76), y: my(35.69) }; this.zoom = 12;
      this.lines = []; this.marks = []; this.cells = []; this.rider = null; this.tiles = new Map(); this.onClick = null; this.onMark = null; this.onDrag = null;
      new ResizeObserver(() => this.resize()).observe(el);
      this.bind(); this.resize();
    }
    get scale() { return TILE * 2 ** this.zoom; }
    resize() {
      const r = this.el.getBoundingClientRect(), d = window.devicePixelRatio || 1;
      this.w = r.width; this.h = r.height; this.canvas.width = Math.round(r.width * d); this.canvas.height = Math.round(r.height * d);
      this.canvas.style.width = r.width + "px"; this.canvas.style.height = r.height + "px"; this.g.setTransform(d, 0, 0, d, 0, 0); this.draw();
    }
    toScreen(lat, lng) { return [(mx(lng) - this.center.x) * this.scale + this.w / 2, (my(lat) - this.center.y) * this.scale + this.h / 2]; }
    toLatLng(px, py) { return { lat: latOf((py - this.h / 2) / this.scale + this.center.y), lng: lngOf((px - this.w / 2) / this.scale + this.center.x) }; }
    zoomAt(px, py, to) {
      const z = Math.max(MIN, Math.min(MAX, to)), x = (px - this.w / 2) / this.scale + this.center.x, y = (py - this.h / 2) / this.scale + this.center.y;
      this.zoom = z; this.center = { x: x - (px - this.w / 2) / this.scale, y: y - (py - this.h / 2) / this.scale }; this.draw();
    }
    move(lat, lng) { this.center = { x: mx(lng), y: my(lat) }; this.draw(); }
    fit(points, pad = 50) {
      if (!points.length || !this.w) return;
      const xs = points.map((p) => mx(p[1])), ys = points.map((p) => my(p[0]));
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      this.zoom = Math.max(MIN, Math.min(16.5, Math.log2(Math.min((this.w - pad * 2) / Math.max(1e-9, x1 - x0), (this.h - pad * 2) / Math.max(1e-9, y1 - y0)) / TILE)));
      this.center = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }; this.draw();
    }
    bind() {
      const pointers = new Map(); let moved = 0, pinch = null;
      const at = (e) => { const r = this.canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
      this.canvas.addEventListener("pointerdown", (e) => { this.canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, at(e)); moved = 0; pinch = null; });
      this.canvas.addEventListener("pointermove", (e) => {
        const p = at(e), last = pointers.get(e.pointerId);
        if (!last) { this.canvas.style.cursor = this.markAt(p) ? "pointer" : "crosshair"; return; }
        pointers.set(e.pointerId, p);
        if (pointers.size === 2) {
          const [a, b] = [...pointers.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
          if (pinch) this.zoomAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, this.zoom + Math.log2(d / pinch));
          pinch = d; moved += 10; return;
        }
        moved += Math.abs(p[0] - last[0]) + Math.abs(p[1] - last[1]);
        if (moved > 4) { this.center.x -= (p[0] - last[0]) / this.scale; this.center.y -= (p[1] - last[1]) / this.scale; if (this.onDrag) this.onDrag(); this.draw(); }
      });
      const up = (e) => {
        const was = pointers.delete(e.pointerId);
        if (e.type !== "pointerup" || !was || moved > 4) return;
        const p = at(e), m = this.markAt(p);
        if (m && this.onMark) this.onMark(m, p); else if (this.onClick) this.onClick(this.toLatLng(...p), p);
      };
      this.canvas.addEventListener("pointerup", up); this.canvas.addEventListener("pointercancel", up);
      this.canvas.addEventListener("wheel", (e) => { e.preventDefault(); this.zoomAt(...at(e), this.zoom - Math.max(-0.6, Math.min(0.6, e.deltaY * (e.ctrlKey ? 0.01 : 0.003)))); if (this.onDrag) this.onDrag(); }, { passive: false });
    }
    markAt([x, y]) {
      return this.marks.slice().reverse().find((m) => { if (!m.id) return false; const [a, b] = this.toScreen(m.lat, m.lng); return Math.hypot(a - x, b - y) <= (m.r || 7) + 5; }) || null;
    }
    set({ lines, marks, cells }) { if (lines) this.lines = lines; if (marks) this.marks = marks; if (cells) this.cells = cells; this.draw(); }
    setRider(rider) { this.rider = rider; this.draw(); }
    draw() { if (!this.waiting) { this.waiting = true; requestAnimationFrame(() => { this.waiting = false; this.paint(); }); } }
    tile(z, x, y) {
      const key = `${z}/${x}/${y}`; let t = this.tiles.get(key);
      if (!t) {
        t = new Image(); t.crossOrigin = "anonymous"; t.onload = () => { t.ok = true; this.draw(); };
        t.src = `https://cyberjapandata.gsi.go.jp/xyz/pale/${key}.png`; this.tiles.set(key, t);
        if (this.tiles.size > 400) this.tiles.delete(this.tiles.keys().next().value);
      }
      return t.ok ? t : null;
    }
    paint() {
      const g = this.g; if (!this.w || !this.h) return;
      g.fillStyle = "#eef1f0"; g.fillRect(0, 0, this.w, this.h);
      const z = Math.max(MIN, Math.min(18, Math.round(this.zoom + 0.2))), n = 2 ** z, size = this.scale / n;
      const x0 = Math.floor((this.center.x - this.w / 2 / this.scale) * n), x1 = Math.floor((this.center.x + this.w / 2 / this.scale) * n);
      const y0 = Math.floor((this.center.y - this.h / 2 / this.scale) * n), y1 = Math.floor((this.center.y + this.h / 2 / this.scale) * n);
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        if (x < 0 || y < 0 || x >= n || y >= n) continue;
        const px = (x / n - this.center.x) * this.scale + this.w / 2, py = (y / n - this.center.y) * this.scale + this.h / 2;
        const t = this.tile(z, x, y);
        if (t) g.drawImage(t, px, py, size + 0.5, size + 0.5);
        else { let k = 1; while (k < 5 && z - k >= MIN) { const f = 2 ** k, up = this.tiles.get(`${z - k}/${Math.floor(x / f)}/${Math.floor(y / f)}`); if (up && up.ok) { const s = TILE / f; g.drawImage(up, (x % f) * s, (y % f) * s, s, s, px, py, size + 0.5, size + 0.5); break; } k++; } }
      }
      // 地図の文字と線を薄くする（走る線を見せるため）
      g.fillStyle = "rgba(255,255,255,.38)"; g.fillRect(0, 0, this.w, this.h);
      // 走った道の印（約20mの升目）
      const cell = Math.max(11, 0.00022 / 360 * this.scale); g.fillStyle = "rgba(120,200,150,.55)";
      for (const [lat, lng] of this.cells) { const [x, y] = this.toScreen(lat, lng); if (x > -cell && y > -cell && x < this.w + cell && y < this.h + cell) g.fillRect(x - cell / 2, y - cell / 2, cell, cell); }
      g.lineJoin = g.lineCap = "round";
      for (const l of this.lines) {
        if (!l.line || l.line.length < 2) continue;
        g.beginPath(); l.line.forEach((p, i) => { const [x, y] = this.toScreen(p[0], p[1]); i ? g.lineTo(x, y) : g.moveTo(x, y); });
        if (l.edge) { g.setLineDash([]); g.strokeStyle = l.edge; g.lineWidth = (l.width || 5) + 3; g.stroke(); }
        g.setLineDash(l.dash || []); g.strokeStyle = l.color; g.lineWidth = l.width || 5; g.globalAlpha = l.alpha ?? 1; g.stroke(); g.globalAlpha = 1; g.setLineDash([]);
      }
      g.textAlign = "center"; g.textBaseline = "middle";
      for (const m of this.marks) {
        const [x, y] = this.toScreen(m.lat, m.lng), r = m.r || 7;
        if (x < -40 || y < -40 || x > this.w + 40 || y > this.h + 40) continue;
        g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = m.color; g.fill(); g.lineWidth = 2; g.strokeStyle = "#fff"; g.stroke();
        if (m.label) { g.fillStyle = "#fff"; g.font = `700 ${Math.round(r * 1.2)}px -apple-system,sans-serif`; g.fillText(m.label, x, y + 0.5); }
      }
      if (this.rider) {
        const [x, y] = this.toScreen(this.rider.lat, this.rider.lng);
        g.save(); g.translate(x, y); g.rotate(this.rider.heading * Math.PI / 180);
        g.beginPath(); g.arc(0, 0, 15, 0, 7); g.fillStyle = "rgba(255,255,255,.92)"; g.fill(); g.lineWidth = 2; g.strokeStyle = this.rider.color; g.stroke();
        g.beginPath(); g.moveTo(0, -11); g.lineTo(8, 8); g.lineTo(0, 4); g.lineTo(-8, 8); g.closePath(); g.fillStyle = this.rider.color; g.fill();
        // ブレーキ灯（うしろ）
        if (this.rider.brakes) { g.beginPath(); g.arc(0, 12, 5, 0, 7); g.fillStyle = "#ff2d1f"; g.fill(); g.lineWidth = 1.5; g.strokeStyle = "#fff"; g.stroke(); }
        g.restore();
      }
    }
  }
  window.RideMap = RideMap;
})();
