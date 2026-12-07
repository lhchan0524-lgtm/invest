/* ══════════════════════════════════════════════════════════════════════
   MIDB — 화면들을 잇는 얇은 층
     · 파이어베이스가 설정돼 있으면  → 기기와 기기를 잇는다 (진짜 실시간)
     · 비어 있으면                  → 한 브라우저 안에서만 잇는다 (연습 모드)
   두 경우 모두 바깥에서 보이는 사용법은 똑같다.
   ══════════════════════════════════════════════════════════════════════ */
(function (W) {
  'use strict';

  var CFG   = (W.MI_CONFIG || {});
  var FB    = CFG.firebase || {};
  var ROOM  = String(CFG.roomId || 'room').replace(/[.#$\[\]\/]/g, '-');
  var USE_FB = !!(FB.databaseURL && FB.apiKey);

  /* 갈래
       state · pub      진행 상태와 공개된 시세 — 누구나 읽고, 선생님만 쓴다
       orders           팀 주문 — 누구나 읽고 쓴다
       signup           신청한 팀 이름과 시각만 — 누구나 읽고 쓴다 (남은 자리 표시용)
       psignup          신청 명단 전체(이름·학번) — 학생은 쓰기만, 읽기는 로그인한 선생님만  (private/signup)
       preflect         개인 성찰지 — 학생은 쓰기만, 읽기는 로그인한 선생님만                (private/reflect)
     읽기·쓰기 제한은 파이어베이스 보안 규칙이 한다 (설치 안내 03). 연습 모드에는 제한이 없다. */
  var cbs = { state: [], orders: [], pub: [], signup: [], psignup: [], preflect: [], status: [], auth: [] };
  var cache = { state: null, orders: {}, pub: null, signup: {}, psignup: {}, preflect: {} };
  /* 선생님 로그인 — 연습 모드에서는 필요 없다(항상 선생님으로 본다) */
  var authState = { needed: USE_FB, ready: !USE_FB, user: USE_FB ? null : { local: true, name: '연습 모드', email: '' }, denied: false, error: '' };
  var status = { state: USE_FB ? 'connecting' : 'local', msg: '', at: 0 };

  function fire(k, v) { cbs[k].forEach(function (f) { try { f(v); } catch (e) {} }); }
  function setStatus(s, m) {
    status = { state: s, msg: m || '', at: Date.now() };
    fire('status', status);
  }
  function on(k) { return function (cb) { cbs[k].push(cb); if (cache[k] != null) { try { cb(cache[k]); } catch (e) {} } }; }
  function setAuth(patch) {
    authState = Object.assign({}, authState, patch);
    fire('auth', authState);
  }

  /* ───────────────────── 연습 모드 (한 브라우저 안) ───────────────────── */
  var LK = 'mockinvest.room.' + ROOM;
  var BC = (typeof BroadcastChannel !== 'undefined') ? new BroadcastChannel(LK) : null;

  /* 갈래(state · orders · pub · signup)마다 저장 칸을 따로 둔다.
     한 칸에 통째로 쓰면, 한 창이 자기 갈래를 저장하는 순간 다른 창이 막 넣은
     주문을 옛 값으로 덮어쓰는 일이 생긴다. */
  var KEYS = ['state', 'orders', 'pub', 'signup', 'psignup', 'preflect'];
  function lkey(k) { return LK + '.' + k; }
  function lreadKey(k) {
    try {
      var v = localStorage.getItem(lkey(k));
      return v == null ? undefined : JSON.parse(v);
    } catch (e) { return undefined; }
  }
  function lread() {
    var d = {};
    KEYS.forEach(function (k) { var v = lreadKey(k); if (v !== undefined) d[k] = v; });
    return d;
  }
  function lwrite(patch) {
    Object.keys(patch).forEach(function (k) {
      try { localStorage.setItem(lkey(k), JSON.stringify(patch[k])); } catch (e) {}
    });
    if (BC) { try { BC.postMessage(patch); } catch (e) {} }     // 바뀐 갈래만 알린다
    lapply(patch);
  }
  /* 읽고-고치고-쓰기는 다른 창이 쓴 최신 값에서 시작한다 */
  function lfresh(k) {
    var v = lreadKey(k);
    return JSON.parse(JSON.stringify(v !== undefined && v !== null ? v : (cache[k] || {})));
  }
  function lapply(d) {
    KEYS.forEach(function (k) {
      if (!(k in d)) return;                                   // 안 건드린 갈래는 그대로
      if (JSON.stringify(d[k]) === JSON.stringify(cache[k])) return;
      cache[k] = d[k];
      fire(k, cache[k]);
    });
  }
  if (!USE_FB) {
    if (BC) BC.onmessage = function (e) { lapply(e.data || {}); };
    W.addEventListener('storage', function (e) {
      if (!e.key || e.key.indexOf(LK + '.') !== 0) return;
      var k = e.key.slice(LK.length + 1), o = {};
      try { o[k] = e.newValue == null ? null : JSON.parse(e.newValue); } catch (x) { return; }
      lapply(o);
    });
    setTimeout(function () { lapply(lread()); }, 0);
  }

  /* ───────────────────── 파이어베이스 모드 ───────────────────── */
  var fdb = null, pending = [];
  function loadScript(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement('script');
      s.src = src; s.onload = res; s.onerror = function () { rej(new Error(src)); };
      document.head.appendChild(s);
    });
  }
  function initFb() {
    var V = 'https://www.gstatic.com/firebasejs/10.12.0/';
    loadScript(V + 'firebase-app-compat.js')
      .then(function () { return loadScript(V + 'firebase-database-compat.js'); })
      .then(function () { return loadScript(V + 'firebase-auth-compat.js').catch(function () { return null; }); })
      .then(function () {
        W.firebase.initializeApp(FB);
        fdb = W.firebase.database();
        var base = fdb.ref('rooms/' + ROOM);
        initAuth(base);
        base.child('state').on('value', function (s) {
          cache.state = s.val() || null; if (cache.state) fire('state', cache.state);
        });
        base.child('orders').on('value', function (s) {
          cache.orders = s.val() || {}; fire('orders', cache.orders);
        });
        base.child('pub').on('value', function (s) {
          cache.pub = s.val() || null; if (cache.pub) fire('pub', cache.pub);
        });
        base.child('signup').on('value', function (s) {
          cache.signup = s.val() || {}; fire('signup', cache.signup);
        });
        fdb.ref('.info/connected').on('value', function (s) {
          setStatus(s.val() ? 'online' : 'offline',
                    s.val() ? '' : '연결이 끊겼습니다. 잠시 뒤 자동으로 다시 붙습니다.');
        });
        pending.splice(0).forEach(function (f) { f(); });
      })
      .catch(function (e) {
        setStatus('error', '파이어베이스에 연결하지 못했습니다. 주소·인터넷을 확인하세요.');
      });
  }
  function fbDo(f) { if (fdb) f(); else pending.push(f); }

  /* 선생님 로그인 — 구글 계정. 로그인하면 선생님만 읽는 갈래(명단·성찰지)를 듣기 시작한다.
     학생 화면은 로그인하지 않으므로 이 갈래를 읽을 수 없다(보안 규칙). */
  var fauth = null, privOn = false;
  function initAuth(base) {
    if (!W.firebase.auth) { setAuth({ ready: true, error: '로그인 모듈을 불러오지 못했습니다.' }); return; }
    fauth = W.firebase.auth();
    fauth.onAuthStateChanged(function (u) {
      if (u) {
        setAuth({ ready: true, user: { email: u.email || '', name: u.displayName || u.email || '선생님' }, denied: false, error: '' });
        if (status.state === 'error') setStatus('online', '');      /* 로그인 전에 거부된 쓰기 경고를 지운다 */
        unlistenPrivate(base); listenPrivate(base);                 /* 계정이 바뀌었을 수 있다 — 새로 듣는다 */
      } else {
        unlistenPrivate(base);
        cache.psignup = {}; cache.preflect = {};
        setAuth({ ready: true, user: null, denied: false });
        fire('psignup', cache.psignup); fire('preflect', cache.preflect);
      }
    });
  }
  function listenPrivate(base) {
    if (privOn) return; privOn = true;
    var deny = function () {       /* 로그인은 했지만 규칙에 적힌 선생님 계정이 아니다 */
      setAuth({ denied: true, error: '이 계정은 보안 규칙에 적힌 선생님 계정이 아닙니다.' });
    };
    base.child('private/signup').on('value', function (s) { cache.psignup = s.val() || {}; fire('psignup', cache.psignup); }, deny);
    base.child('private/reflect').on('value', function (s) { cache.preflect = s.val() || {}; fire('preflect', cache.preflect); }, deny);
  }
  function unlistenPrivate(base) {
    if (!privOn) return; privOn = false;
    base.child('private/signup').off(); base.child('private/reflect').off();
  }
  /* 쓰기가 규칙에 막히면 선생님 화면에 알린다 */
  function denied(e) {
    var msg = String((e && (e.code || e.message)) || '');
    var txt = '내보내지 못함 — 선생님 로그인 필요';
    if (/permission/i.test(msg) && !(status.state === 'error' && status.msg === txt)) setStatus('error', txt);
  }
  if (USE_FB) initFb();

  /* 파이어베이스는 undefined·NaN이 한 칸이라도 섞이면 쓰기 전체를 거부한다(예외를 던진다).
     보내기 전에 JSON으로 한 번 걸러 그런 칸을 없앤다 — 연습 모드와 똑같은 모양이 된다 */
  function clean(v) { return v === undefined ? null : JSON.parse(JSON.stringify(v)); }

  /* ───────────────────── 공개 사용법 ───────────────────── */
  function teamKey(i) { return 't' + i; }

  W.MIDB = {
    mode: USE_FB ? 'firebase' : 'local',
    roomId: ROOM,
    teamKey: teamKey,
    status: function () { return status; },
    onStatus: function (cb) { cbs.status.push(cb); try { cb(status); } catch (e) {} },
    onState:  on('state'),
    onOrders: on('orders'),
    onPublic: on('pub'),
    onSignups: on('signup'),

    setState: function (st) {
      st = clean(Object.assign({}, st, { at: Date.now() }));
      if (USE_FB) fbDo(function () { fdb.ref('rooms/' + ROOM + '/state').set(st).catch(denied); });
      else lwrite({ state: st });
    },

    setPublic: function (p) {
      p = clean(p);
      if (USE_FB) fbDo(function () { fdb.ref('rooms/' + ROOM + '/pub').set(p).catch(denied); });
      else lwrite({ pub: p });
    },

    /* 학생이 주문을 낸다 */
    submitOrder: function (round, teamIdx, payload) {
      var rec = clean(Object.assign({}, payload, { at: Date.now() }));
      var path = 'r' + round + '/' + teamKey(teamIdx);
      if (USE_FB) {
        return new Promise(function (res, rej) {
          fbDo(function () {
            fdb.ref('rooms/' + ROOM + '/orders/' + path).set(rec)
               .then(function () { res(true); }, function (e) { rej(e); });
          });
          setTimeout(function () { rej(new Error('시간이 초과되었습니다.')); }, 12000);
        });
      }
      var o = lfresh('orders');
      if (!o['r' + round]) o['r' + round] = {};
      o['r' + round][teamKey(teamIdx)] = rec;
      lwrite({ orders: o });
      return Promise.resolve(true);
    },

    clearOrder: function (round, teamIdx) {
      var path = 'r' + round + '/' + teamKey(teamIdx);
      if (USE_FB) { fbDo(function () { fdb.ref('rooms/' + ROOM + '/orders/' + path).remove(); }); return; }
      var o = lfresh('orders');
      if (o['r' + round]) delete o['r' + round][teamKey(teamIdx)];
      lwrite({ orders: o });
    },

    /* ── 참가 신청 ──────────────────────────────────────────
       공개 갈래(signup)에는 팀 이름과 시각만, 이름·학번은 선생님만 읽는 갈래(private/signup)에 따로 쓴다.
       활동 진행 데이터와 따로 보관한다. 진행을 초기화해도 명단은 남는다. */
    onRoster: on('psignup'),        /* 선생님 화면 전용 — 명단 전체 */
    addSignup: function (rec) {
      var r = clean(Object.assign({}, rec, { at: Date.now() }));
      var pubRec = { team: r.team || '', at: r.at, n: (r.members || []).length };
      if (USE_FB) {
        return new Promise(function (res, rej) {
          fbDo(function () {
            var ref = fdb.ref('rooms/' + ROOM + '/signup').push();
            fdb.ref('rooms/' + ROOM + '/private/signup/' + ref.key).set(r)
              .then(function () { return ref.set(pubRec); })
              .then(function () { res(ref.key); }, rej);
          });
          setTimeout(function () { rej(new Error('시간이 초과되었습니다.')); }, 12000);
        });
      }
      var id = 'L' + Date.now() + '_' + Math.floor(Math.random() * 1000);
      var o = lfresh('signup'), q = lfresh('psignup');
      o[id] = pubRec; q[id] = r;
      lwrite({ signup: o, psignup: q });
      return Promise.resolve(id);
    },

    removeSignup: function (id) {
      if (USE_FB) {
        fbDo(function () {
          fdb.ref('rooms/' + ROOM + '/signup/' + id).remove();
          fdb.ref('rooms/' + ROOM + '/private/signup/' + id).remove();
        });
        return;
      }
      var o = lfresh('signup'), q = lfresh('psignup');
      delete o[id]; delete q[id];
      lwrite({ signup: o, psignup: q });
    },

    clearSignups: function () {
      if (USE_FB) {
        fbDo(function () {
          fdb.ref('rooms/' + ROOM + '/signup').remove();
          fdb.ref('rooms/' + ROOM + '/private/signup').remove().catch(denied);
        });
        return;
      }
      lwrite({ signup: {}, psignup: {} });
    },

    /* ── 개인 성찰지 ─────────────────────────────────────────
       학생이 활동 뒤 자기 휴대폰으로 낸다. 기기마다 하나 — 다시 내면 덮어쓴다.
       학생은 쓰기만 할 수 있고, 읽기는 로그인한 선생님만 (private/reflect). */
    onReflect: on('preflect'),
    submitReflect: function (key, rec) {
      key = 'd' + String(key).replace(/[^0-9A-Za-z]/g, '').slice(0, 40);
      var r = clean(Object.assign({}, rec, { at: Date.now() }));
      if (USE_FB) {
        return new Promise(function (res, rej) {
          fbDo(function () { fdb.ref('rooms/' + ROOM + '/private/reflect/' + key).set(r).then(function () { res(true); }, rej); });
          setTimeout(function () { rej(new Error('시간이 초과되었습니다.')); }, 12000);
        });
      }
      var o = lfresh('preflect'); o[key] = r; lwrite({ preflect: o });
      return Promise.resolve(true);
    },
    clearReflect: function () {
      if (USE_FB) { fbDo(function () { fdb.ref('rooms/' + ROOM + '/private/reflect').remove().catch(denied); }); return; }
      lwrite({ preflect: {} });
    },

    /* ── 선생님 로그인 ── */
    auth: function () { return authState; },
    onAuth: function (cb) { cbs.auth.push(cb); try { cb(authState); } catch (e) {} },
    signIn: function () {
      if (!USE_FB) return Promise.resolve(authState);
      if (!fauth) return Promise.reject(new Error('아직 연결 중입니다. 잠시 뒤 다시 눌러 주세요.'));
      var prov = new W.firebase.auth.GoogleAuthProvider();
      prov.setCustomParameters({ prompt: 'select_account' });       /* 계정을 고르게 한다 — 다른 계정으로 바꿀 때도 쓴다 */
      return fauth.signInWithPopup(prov).then(function () { return authState; }, function (e) {
        var code = (e && e.code) || '';
        var msg = code === 'auth/operation-not-allowed' ? '파이어베이스에서 Google 로그인을 아직 켜지 않았습니다 (설치 안내 03).'
          : code === 'auth/unauthorized-domain' ? '이 사이트 주소가 파이어베이스의 승인된 도메인에 없습니다 (설치 안내 03).'
          : code === 'auth/popup-blocked' ? '로그인 창이 막혔습니다. 주소창 오른쪽에서 팝업을 허용하세요.'
          : code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request' ? '로그인 창을 닫았습니다.'
          : '로그인하지 못했습니다' + (code ? ' (' + code + ')' : '') + '.';
        setAuth({ error: msg });
        throw new Error(msg);
      });
    },
    signOut: function () { if (fauth) return fauth.signOut(); return Promise.resolve(); },

    /* 교사 화면 사본 — 진행 단계·채점·직접 넣은 주문 (시세·뉴스·해설은 넣지 않는다)
       교사 노트북이 꺼져도 다른 컴퓨터에서 시세표만 다시 불러오면 이어 할 수 있게 */
    saveTeacher: function (obj) {
      obj = clean(obj);
      if (USE_FB) fbDo(function () { fdb.ref('rooms/' + ROOM + '/teacher').set(obj).catch(denied); });
      else { try { localStorage.setItem(lkey('teacher'), JSON.stringify(obj)); } catch (e) {} }
    },
    loadTeacher: function () {
      if (!USE_FB) return Promise.resolve(lreadKey('teacher') || null);
      return new Promise(function (res) {
        var done = false;
        fbDo(function () {
          fdb.ref('rooms/' + ROOM + '/teacher').once('value').then(function (s) { done = true; res(s.val()); }, function () { done = true; res(null); });
        });
        setTimeout(function () { if (!done) res(null); }, 8000);
      });
    },

    clearAll: function () {
      /* 진행 상태만 지운다 — 참가 신청 명단은 남긴다 */
      if (USE_FB) {
        fbDo(function () {
          ['state', 'orders', 'pub', 'teacher'].forEach(function (k) {
            fdb.ref('rooms/' + ROOM + '/' + k).remove().catch(denied);
          });
        });
        return;
      }
      try { localStorage.removeItem(lkey('teacher')); } catch (e) {}
      lwrite({ state: null, orders: {}, pub: null });
    }
  };
})(window);
