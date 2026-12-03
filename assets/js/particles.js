(function () {
  'use strict';

  var canvas = document.getElementById('particles');
  if (!canvas || !canvas.getContext) return;

  var ctx = canvas.getContext('2d');
  var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var coarse = window.matchMedia('(hover: none), (pointer: coarse)').matches;
  var small = window.matchMedia('(max-width: 768px)').matches;

  var COUNT = (small || coarse) ? 16 : 40;
  var LINK_DIST = (small || coarse) ? 110 : 150;
  var dpr = 1;
  var W = 0, H = 0;
  var particles = [];
  var mouse = { x: null, y: null, r: 150 };

  function rand(a, b) { return a + Math.random() * (b - a); }

  function resize() {
    W = canvas.clientWidth;
    H = canvas.clientHeight;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function init() {
    particles = [];
    for (var i = 0; i < COUNT; i++) {
      particles.push({
        x: rand(0, W),
        y: rand(0, H),
        vx: rand(-0.25, 0.25),
        vy: rand(-0.25, 0.25),
        r: rand(1.2, 2.6),
        o: rand(0.35, 0.9)
      });
    }
  }

  function line(x1, y1, x2, y2, color, width) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  function draw() {
    ctx.clearRect(0, 0, W, H);

    for (var i = 0; i < particles.length; i++) {
      var p = particles[i];

      p.x += p.vx;
      p.y += p.vy;
      if (p.x < -20) p.x = W + 20; else if (p.x > W + 20) p.x = -20;
      if (p.y < -20) p.y = H + 20; else if (p.y > H + 20) p.y = -20;

      if (mouse.x !== null) {
        var mdx = p.x - mouse.x;
        var mdy = p.y - mouse.y;
        var md = Math.sqrt(mdx * mdx + mdy * mdy);
        if (md < mouse.r && md > 0.01) {
          var f = (mouse.r - md) / mouse.r * 0.05;
          p.x += mdx / md * f;
          p.y += mdy / md * f;
        }
      }

      for (var j = i + 1; j < particles.length; j++) {
        var q = particles[j];
        var dx = p.x - q.x;
        var dy = p.y - q.y;
        var d2 = dx * dx + dy * dy;
        if (d2 < LINK_DIST * LINK_DIST) {
          var d = Math.sqrt(d2);
          var a = (1 - d / LINK_DIST) * 0.22;
          line(p.x, p.y, q.x, q.y, 'rgba(90,150,235,' + a + ')', 0.6);
        }
      }

      if (mouse.x !== null) {
        var ldx = p.x - mouse.x;
        var ldy = p.y - mouse.y;
        var ld = Math.sqrt(ldx * ldx + ldy * ldy);
        if (ld < mouse.r) {
          var b = (1 - ld / mouse.r) * 0.4;
          line(p.x, p.y, mouse.x, mouse.y, 'rgba(106,165,240,' + b + ')', 0.8);
        }
      }

      ctx.fillStyle = 'rgba(160,200,255,' + p.o + ')';
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function loop() {
    draw();
    if (!reduced) window.requestAnimationFrame(loop);
  }

  resize();
  init();
  if (reduced) { draw(); } else { window.requestAnimationFrame(loop); }

  window.addEventListener('resize', function () {
    resize();
    init();
    if (reduced) draw();
  });

  window.addEventListener('mousemove', function (e) {
    mouse.x = e.clientX;
    mouse.y = e.clientY;
  });
  window.addEventListener('mouseleave', function () {
    mouse.x = null;
    mouse.y = null;
  });

  if (coarse) {
    window.addEventListener('touchmove', function (e) {
      if (e.touches.length) {
        mouse.x = e.touches[0].clientX;
        mouse.y = e.touches[0].clientY;
      }
    }, { passive: true });
    window.addEventListener('touchend', function () {
      mouse.x = null;
      mouse.y = null;
    });
  }
})();
