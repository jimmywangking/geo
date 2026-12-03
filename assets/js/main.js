(function () {
  'use strict';

  // 导航栏滚动态
  var nav = document.getElementById('nav');
  var toTop = document.getElementById('toTop');

  function onScroll() {
    var y = window.scrollY;
    if (y > 40) { nav.classList.add('scrolled'); } else { nav.classList.remove('scrolled'); }
    if (y > 600) { toTop.classList.add('show'); } else { toTop.classList.remove('show'); }
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // 移动端菜单
  var menuBtn = document.getElementById('menuBtn');
  var navLinks = document.getElementById('navLinks');
  menuBtn.addEventListener('click', function () {
    navLinks.classList.toggle('open');
  });
  navLinks.querySelectorAll('a').forEach(function (a) {
    a.addEventListener('click', function () { navLinks.classList.remove('open'); });
  });

  // 回到顶部
  toTop.addEventListener('click', function () {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  // 滚动进入动画
  var revealEls = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
      });
    }, { threshold: 0.12 });
    revealEls.forEach(function (el) { io.observe(el); });
  } else {
    revealEls.forEach(function (el) { el.classList.add('in'); });
  }

  // 图片 lightbox
  var lightbox = document.getElementById('lightbox');
  var lightboxImg = document.getElementById('lightboxImg');
  var lightboxClose = document.getElementById('lightboxClose');
  var lightboxMask = document.getElementById('lightboxMask');

  document.querySelectorAll('.case-img').forEach(function (fig) {
    fig.addEventListener('click', function () {
      var full = fig.getAttribute('data-full');
      if (!full) return;
      lightboxImg.src = full;
      lightbox.classList.add('show');
      document.body.style.overflow = 'hidden';
    });
  });
  function closeLightbox() {
    lightbox.classList.remove('show');
    document.body.style.overflow = '';
    lightboxImg.src = '';
  }
  lightboxClose.addEventListener('click', closeLightbox);
  lightboxMask.addEventListener('click', closeLightbox);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeLightbox();
  });

  // 复制企业微信
  var copyBtn = document.getElementById('copyWx');
  var copyHint = document.getElementById('copyHint');
  var wxText = document.getElementById('wxText');
  if (copyBtn && wxText) {
    copyBtn.addEventListener('click', function () {
      var val = wxText.textContent.trim();
      var done = function () { copyHint.textContent = '已复制：' + val + '，请前往微信添加。'; };
      var fail = function () { copyHint.textContent = '复制失败，请手动记录：' + val; };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(val).then(done, fail);
      } else {
        var ta = document.createElement('textarea');
        ta.value = val; document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); done(); } catch (e) { fail(); }
        document.body.removeChild(ta);
      }
    });
  }

  // 3D tilt 视差（仅支持 hover 的桌面设备、且未开启减弱动效）
  var canHover = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (canHover && !reducedMotion) {
    document.querySelectorAll('.tilt').forEach(function (el) {
      var isImg = el.classList.contains('case-img');
      var maxDeg = isImg ? 5 : 8;
      var lift = isImg ? 2 : 5;
      el.addEventListener('mousemove', function (e) {
        var r = el.getBoundingClientRect();
        var px = (e.clientX - r.left) / r.width - 0.5;
        var py = (e.clientY - r.top) / r.height - 0.5;
        el.style.transition = 'transform .18s ease, opacity .7s ease';
        el.style.transform = 'perspective(900px) rotateX(' + (-py * maxDeg).toFixed(2) +
          'deg) rotateY(' + (px * maxDeg).toFixed(2) + 'deg) translateY(-' + lift + 'px)';
      });
      el.addEventListener('mouseleave', function () {
        el.style.transition = 'transform .45s ease, opacity .7s ease';
        el.style.transform = 'perspective(900px) rotateX(0deg) rotateY(0deg) translateY(0)';
      });
    });
  }
})();
