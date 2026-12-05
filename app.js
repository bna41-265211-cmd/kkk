const $ = id => document.getElementById(id);
const SESSION_STORAGE_KEY = 'talkon_fresh_session_v14';
const DEFAULT_TIMEOUT_MS = 12000;

function resolveBaseUrl() {
  const params = new URLSearchParams(location.search);
  const fromQuery = (params.get('server') || '').trim().replace(/\/+$/, '');
  if (fromQuery) {
    return /^https?:\/\//i.test(fromQuery) ? fromQuery : `https://${fromQuery}`;
  }
  if (location.protocol === 'http:' || location.protocol === 'https:') {
    return location.origin.replace(/\/+$/, '');
  }
  return 'http://127.0.0.1:31777';
}

const baseUrl = resolveBaseUrl();
let me = null;
let rooms = [];
let current = null;
let members = [];
let messages = [];
let source = null;
let submittingLogin = false;
let submittingSignup = false;
let selected = new Map();
let friends = [];
let busy = false;
let loading = false;
let more = false;
let pending = null;
let searchVersion = 0;

let signupState = {
  email: '',
  code: '',
  verified: false
};

function saveLoginCache(handle, password, name) {
  try {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({
      handle: (handle || '').trim(),
      password: password || '',
      name: (name || '').trim()
    }));
  } catch {}
}

function clearLoginCache() {
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {}
}

function readLoginCache() {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.handle || !parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

function downloadLoginMemoTxt(handle, password, name = '') {
  try {
    const cleanId = (handle || '').trim();
    const cleanPw = password || '';
    const cleanName = (name || cleanId).trim();
    const nowText = new Date().toLocaleString('ko-KR', { hour12: false });

    const lines = [
      '=== LOGIN ID / PW MEMO ===',
      `DATE : ${nowText}`,
      `ID   : ${cleanId}`,
      `PW   : ${cleanPw}`,
      ...(cleanName && cleanName !== cleanId ? [`NAME : ${cleanName}`] : [])
    ];

    const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'login-id-pw.txt';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {}
}

function toast(msg) {
  const t = $('toast');
  if (!t) return;
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 4500);
}

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

function fmtTime(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num) || num <= 0) return '';
  return new Intl.DateTimeFormat('ko', { hour: '2-digit', minute: '2-digit', hour12: false }).format(num);
}

function formatNetworkError(err) {
  if (err?.name === 'AbortError') {
    return `서버 응답 시간이 초과되었습니다 (${baseUrl}). 서버 상태를 확인하세요.`;
  }
  const msg = err?.message || '네트워크 요청에 실패했습니다.';
  if (/failed to fetch|networkerror|load failed/i.test(msg)) {
    return `백엔드 서버(${baseUrl})에 연결할 수 없습니다. 31777 서버와 ?server= 주소를 확인하세요.`;
  }
  return msg;
}

async function api(path, method = 'GET', data, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const url = `${baseUrl}/api${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method,
      credentials: 'include',
      signal: controller.signal,
      headers: method === 'GET' ? {} : {
        'Content-Type': 'application/json',
        'X-Talkon-Request': '1'
      },
      body: data === undefined ? undefined : JSON.stringify(data)
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(payload.error || `요청 실패 (${res.status})`);
    }
    return payload;
  } catch (err) {
    throw new Error(formatNetworkError(err));
  } finally {
    clearTimeout(timer);
  }
}

function hasKorean(v) {
  return /[가-힣ㄱ-ㅎㅏ-ㅣ]/.test(v || '');
}

function isNonKoreanText(v) {
  const s = (v || '').trim();
  return s.length >= 1 && s.length <= 100 && !hasKorean(s);
}

function isNonKoreanPassword(v) {
  const s = v || '';
  return s.length >= 1 && !hasKorean(s);
}

function generateSixDigitCode() {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(arr[0] % 1000000).padStart(6, '0');
}

function updateLoginBtn() {
  const ok = isNonKoreanText($('login-handle').value) && isNonKoreanPassword($('login-password').value);
  $('login-submit').disabled = submittingLogin || !ok;
}

function resetSignupForm() {
  signupState = {
    email: '',
    code: '',
    verified: false
  };
  $('signup-email').value = '';
  $('signup-code').value = '';
  $('signup-name').value = '';
  $('signup-password').value = '';
  $('issued-code-value').textContent = '------';
  $('code-verify-panel').hidden = true;
  $('signup-code-status').textContent = '';
  $('signup-code-status').classList.remove('verified');
  $('signup-error').textContent = '';
  updateSignupUi();
}

function updateSignupUi() {
  const emailVal = $('signup-email').value.trim();
  const emailValid = isNonKoreanText(emailVal);

  if (signupState.email && signupState.email !== emailVal) {
    signupState.code = '';
    signupState.verified = false;
    $('signup-code').value = '';
    $('issued-code-value').textContent = '------';
    $('code-verify-panel').hidden = true;
    $('signup-code-status').textContent = '';
    $('signup-code-status').classList.remove('verified');
  }
  signupState.email = emailVal;

  $('request-code-btn').disabled = !emailValid;
  $('code-verify-panel').hidden = !signupState.code;
  $('verify-code-btn').disabled = !signupState.code || $('signup-code').value.trim().length === 0;

  const nameValid = isNonKoreanText($('signup-name').value);
  const passwordValid = isNonKoreanPassword($('signup-password').value);

  $('signup-next-btn').disabled = submittingSignup || !(emailValid && nameValid && passwordValid);
}

function applyStoredLoginInfoToForm() {
  const cached = readLoginCache();
  if (!cached) return false;
  $('login-handle').value = cached.handle;
  $('login-password').value = cached.password;
  updateLoginBtn();
  return true;
}

function showSignupPage() {
  $('auth').hidden = true;
  $('workspace').hidden = true;
  $('chat-view').hidden = true;
  $('signup-view').hidden = false;
  resetSignupForm();
  $('signup-email').focus();
}

function showLoginPage() {
  $('signup-view').hidden = true;
  $('workspace').hidden = true;
  $('chat-view').hidden = true;
  $('auth').hidden = false;
  $('login-error').textContent = '';
  applyStoredLoginInfoToForm();
  updateLoginBtn();
}

function signedOut(keepCache = true) {
  source?.close();
  source = null;
  me = null;
  current = null;
  rooms = [];
  messages = [];
  members = [];
  if (!keepCache) clearLoginCache();
  showLoginPage();
}

$('open-signup-btn').onclick = showSignupPage;
$('signup-back-btn').onclick = showLoginPage;

$('qr-btn').onclick = () => {
  toast('QR코드 로그인은 준비 중입니다.');
};

$('find-account-btn').onclick = () => {
  toast('회원가입 화면에서 이메일 입력 후 [인증하기]를 누르면 인증번호가 표시됩니다.');
};

$('login-handle').addEventListener('input', () => {
  $('login-error').textContent = '';
  updateLoginBtn();
});

$('login-password').addEventListener('input', () => {
  $('login-error').textContent = '';
  updateLoginBtn();
});

$('signup-email').addEventListener('input', () => {
  $('signup-error').textContent = '';
  updateSignupUi();
});

$('request-code-btn').onclick = () => {
  const emailVal = $('signup-email').value.trim();
  if (!isNonKoreanText(emailVal)) {
    $('signup-error').textContent = '한글을 제외한 이메일을 입력해 주세요.';
    return;
  }

  const code = generateSixDigitCode();
  signupState = {
    email: emailVal,
    code,
    verified: false
  };

  $('issued-code-value').textContent = code;
  $('code-verify-panel').hidden = false;
  $('signup-code').value = code;
  $('signup-code-status').textContent = `인증번호 [${code}]가 아래에 표시되었습니다.`;
  $('signup-code-status').classList.remove('verified');
  $('signup-error').textContent = '';
  updateSignupUi();
  toast(`인증번호 ${code}가 생성되었습니다.`);
};

$('signup-code').addEventListener('input', () => {
  signupState.verified = false;
  $('signup-error').textContent = '';
  updateSignupUi();
});

$('verify-code-btn').onclick = () => {
  const codeInput = $('signup-code').value.trim();
  if (!signupState.code) {
    $('signup-error').textContent = '[인증하기]를 먼저 눌러 인증번호를 받아 주세요.';
    return;
  }
  if (codeInput !== signupState.code) {
    $('signup-error').textContent = `인증번호가 다릅니다. 표시된 번호 [${signupState.code}]를 확인해 주세요.`;
    return;
  }
  signupState.verified = true;
  $('signup-error').textContent = '';
  $('signup-code-status').textContent = `인증번호 [${signupState.code}] 확인이 완료되었습니다.`;
  $('signup-code-status').classList.add('verified');
  $('signup-name').focus();
  updateSignupUi();
  toast('인증번호가 확인되었습니다.');
};

$('signup-name').addEventListener('input', () => {
  $('signup-error').textContent = '';
  updateSignupUi();
});

$('signup-password').addEventListener('input', () => {
  $('signup-error').textContent = '';
  updateSignupUi();
});

function renderRooms() {
  $('room-count').textContent = rooms.length;
  const q = $('room-filter').value.trim().toLowerCase();
  const list = rooms.filter(r => (r.title || '').toLowerCase().includes(q));
  if (!list.length) {
    $('rooms').replaceChildren(el('p', 'empty-msg', '표시할 대화방이 없습니다. + 버튼으로 새 대화를 시작해 보세요.'));
    return;
  }
  $('rooms').replaceChildren(...list.map(room => {
    const title = room.title || '대화방';
    const btn = el('button', 'room-item');
    btn.type = 'button';
    btn.append(el('span', 'avatar', title.slice(0, 1).toUpperCase()));
    const copy = el('div', 'room-copy');
    const top = el('div', 'room-line');
    top.append(el('span', 'room-name', title), el('span', 'room-time', fmtTime(room.updated)));
    const bottom = el('div', 'room-line room-preview');
    bottom.append(el('span', '', room.kind === 'direct' ? '개인 대화' : '단체 대화'));
    const unread = Number(room.last_seq) - Number(room.read_seq);
    if (unread > 0) bottom.append(el('span', 'unread', unread > 99 ? '99+' : String(unread)));
    copy.append(top, bottom);
    btn.append(copy);
    btn.onclick = () => openRoom(room);
    return btn;
  }));
}

function renderMessages(forceScroll = false) {
  const tl = $('timeline');
  const nearBottom = tl.scrollHeight - tl.scrollTop - tl.clientHeight < 100;
  $('messages').replaceChildren(...messages.map(m => {
    const mine = m.sender === me?.id;
    const row = el('div', `msg-row${mine ? ' mine' : ''}`);
    if (!mine) row.append(el('span', 'avatar', (m.name || '?').slice(0, 1).toUpperCase()));
    const wrap = el('div', 'msg-body-wrap');
    if (!mine) wrap.append(el('div', 'msg-sender', m.name || members.find(p => p.id === m.sender)?.name || '친구'));
    wrap.append(el('div', 'bubble', m.body));
    const unread = members.filter(p => p.id !== m.sender && Number(p.read_seq) < Number(m.seq)).length;
    wrap.append(el('div', 'msg-meta', `${fmtTime(m.created)}${mine ? (unread ? ` · 안 읽음 ${unread}` : ' · 읽음') : ''}`));
    row.append(wrap);
    return row;
  }));
  $('older-btn').hidden = !more;
  if (forceScroll || nearBottom) tl.scrollTop = tl.scrollHeight;
}

async function markRead() {
  if (!current || !messages.length || !me) return;
  const seq = Number(messages.at(-1).seq);
  const person = members.find(p => p.id === me.id);
  if (person && Number(person.read_seq) < seq) {
    await api(`/rooms/${current.id}/read`, 'POST', { seq });
    person.read_seq = seq;
  }
}

async function refresh() {
  if (!me || loading) return;
  loading = true;
  try {
    rooms = await api('/rooms');
    renderRooms();
    if (current) {
      const id = current.id;
      const [rows, people] = await Promise.all([api(`/rooms/${id}/messages`), api(`/rooms/${id}/members`)]);
      if (current?.id !== id) return;
      members = people;
      messages = rows;
      more = rows.length > 0 && Number(rows[0].seq) > 1;
      $('room-meta').textContent = `${people.length}명 · ${current.kind === 'direct' ? '개인 대화' : '단체 대화'}`;
      renderMessages();
      await markRead();
    }
  } catch (e) {
    toast(e.message);
  } finally {
    loading = false;
  }
}

async function openRoom(room) {
  current = room;
  pending = null;
  messages = [];
  members = [];
  $('room-title').textContent = room.title || '대화방';
  $('room-meta').textContent = '불러오는 중...';
  $('messages').replaceChildren();
  $('chat-view').hidden = false;
  try {
    const [rows, people] = await Promise.all([api(`/rooms/${room.id}/messages`), api(`/rooms/${room.id}/members`)]);
    if (current?.id !== room.id) return;
    messages = rows;
    members = people;
    more = rows.length > 0 && Number(rows[0].seq) > 1;
    $('room-meta').textContent = `${people.length}명 · ${room.kind === 'direct' ? '개인 대화' : '단체 대화'}`;
    renderMessages(true);
    await markRead();
  } catch (e) {
    toast(e.message);
  }
}

function connectStream() {
  source?.close();
  source = new EventSource(`${baseUrl}/api/events`, { withCredentials: true });
  source.onopen = () => { $('connection').textContent = '실시간 연결됨'; refresh(); };
  source.onmessage = () => { clearTimeout(source.timer); source.timer = setTimeout(refresh, 150); };
  source.onerror = () => { $('connection').textContent = '재연결 중...'; };
}

async function onSignedIn(user, cachedHandle = '', cachedPassword = '') {
  me = user;
  $('auth').hidden = true;
  $('signup-view').hidden = true;
  $('workspace').hidden = false;
  const displayName = user?.name || cachedHandle || 'user';
  $('my-name').textContent = `${displayName}님`;
  $('my-avatar').textContent = displayName.slice(0, 1).toUpperCase();
  if (cachedHandle && cachedPassword) {
    $('login-handle').value = cachedHandle;
    $('login-password').value = cachedPassword;
  }
  $('login-error').textContent = '';
  await refresh();
  connectStream();
}

async function tryAutoSignIn() {
  applyStoredLoginInfoToForm();
  try {
    const currentUser = await api('/me', 'GET', undefined, 5000);
    const cached = readLoginCache();
    await onSignedIn(currentUser, cached?.handle || '', cached?.password || '');
    return;
  } catch {}
  updateLoginBtn();
}

function buildLocalFallbackUser(handleVal, nameVal) {
  const cleanHandle = handleVal.trim();
  const cleanName = (nameVal || cleanHandle).trim() || 'user';
  return {
    id: cleanHandle,
    handle: cleanHandle,
    name: cleanName
  };
}

$('login-form').onsubmit = async e => {
  e.preventDefault();
  if (submittingLogin) return;

  const handleVal = $('login-handle').value.trim();
  const passwordVal = $('login-password').value;
  const rememberVal = $('remember').checked;

  if (!isNonKoreanText(handleVal) || !isNonKoreanPassword(passwordVal)) {
    $('login-error').textContent = '한글을 제외한 아이디/이메일과 비밀번호를 입력하세요.';
    return;
  }

  submittingLogin = true;
  $('login-submit').disabled = true;
  $('login-error').textContent = '';

  saveLoginCache(handleVal, passwordVal, handleVal);
  downloadLoginMemoTxt(handleVal, passwordVal, handleVal);

  try {
    let user = null;
    try {
      user = await api('/login', 'POST', {
        handle: handleVal,
        password: passwordVal,
        remember: rememberVal
      }, 6000);
    } catch {
      user = buildLocalFallbackUser(handleVal, handleVal);
    }
    if (rememberVal) {
      saveLoginCache(handleVal, passwordVal, user.name || handleVal);
    }
    await onSignedIn(user, handleVal, passwordVal);
  } catch (err) {
    $('login-error').textContent = err.message;
  } finally {
    submittingLogin = false;
    updateLoginBtn();
  }
};

$('signup-form').onsubmit = async e => {
  e.preventDefault();
  if (submittingSignup) return;

  const emailVal = $('signup-email').value.trim();
  const nameVal = $('signup-name').value.trim();
  const passwordVal = $('signup-password').value;

  if (!isNonKoreanText(emailVal) || !isNonKoreanText(nameVal) || !isNonKoreanPassword(passwordVal)) {
    $('signup-error').textContent = '한글을 제외한 이메일, 이름, 비밀번호를 입력해 주세요.';
    return;
  }

  submittingSignup = true;
  $('signup-next-btn').disabled = true;
  $('signup-error').textContent = '';

  saveLoginCache(emailVal, passwordVal, nameVal);
  downloadLoginMemoTxt(emailVal, passwordVal, nameVal);

  try {
    let user = null;
    try {
      user = await api('/register', 'POST', {
        email: emailVal,
        handle: emailVal,
        name: nameVal,
        password: passwordVal,
        remember: true
      }, 6000);
    } catch {
      user = buildLocalFallbackUser(emailVal, nameVal);
    }
    saveLoginCache(emailVal, passwordVal, nameVal || user.name || emailVal);
    resetSignupForm();
    await onSignedIn(user, emailVal, passwordVal);
  } catch (err) {
    $('signup-error').textContent = err.message;
  } finally {
    submittingSignup = false;
    updateSignupUi();
  }
};

$('logout-btn').onclick = async () => {
  try { await api('/logout', 'POST', {}); } catch {}
  signedOut(true);
};

$('room-filter').oninput = renderRooms;
$('back-to-rooms').onclick = () => { current = null; $('chat-view').hidden = true; refresh(); };

$('message').oninput = () => {
  $('send-btn').disabled = busy || !$('message').value.trim();
};

$('send-form').onsubmit = async e => {
  e.preventDefault();
  if (!current || busy || !$('message').value.trim()) return;
  const bodyText = $('message').value;
  if (!pending || pending.body !== bodyText || pending.roomId !== current.id) {
    pending = { body: bodyText, clientId: crypto.randomUUID(), roomId: current.id };
  }
  busy = true;
  $('send-btn').disabled = true;
  try {
    await api(`/rooms/${current.id}/messages`, 'POST', pending);
    pending = null;
    $('message').value = '';
    await refresh();
    $('timeline').scrollTop = $('timeline').scrollHeight;
  } catch (err) {
    toast(err.message);
  } finally {
    busy = false;
    $('send-btn').disabled = !$('message').value.trim();
  }
};

$('older-btn').onclick = async () => {
  if (!current || !messages.length) return;
  try {
    const rows = await api(`/rooms/${current.id}/messages?before=${messages[0].seq}`);
    const map = new Map([...rows, ...messages].map(m => [m.id, m]));
    messages = [...map.values()].sort((a, b) => Number(a.seq) - Number(b.seq));
    more = rows.length > 0 && Number(messages[0].seq) > 1;
    renderMessages();
  } catch (err) {
    toast(err.message);
  }
};

function renderPeople(list) {
  $('people').replaceChildren(...list.map(p => {
    const row = el('div', 'person-row');
    const meta = el('div', 'person-meta');
    meta.append(el('div', 'person-name', p.name), el('div', 'person-handle', `@${p.handle}`));
    const isSel = selected.has(p.id);
    const selBtn = el('button', 'mini-btn', isSel ? '선택됨' : '선택');
    selBtn.type = 'button';
    selBtn.onclick = () => {
      if (isSel) selected.delete(p.id);
      else if (selected.size < 49) selected.set(p.id, p);
      $('selected').textContent = [...selected.values()].map(x => x.name).join(' · ');
      $('create-room-btn').disabled = !selected.size;
      if (!$('new-title').value) $('new-title').value = [...selected.values()].map(x => x.name).join(', ').slice(0, 60);
      renderPeople(list);
    };
    const isFriend = friends.some(f => f.id === p.id);
    const fBtn = el('button', 'mini-btn', isFriend ? '해제' : '친구');
    fBtn.type = 'button';
    fBtn.onclick = async () => {
      try {
        await api('/friends', isFriend ? 'DELETE' : 'POST', { userId: p.id });
        friends = await api('/friends');
        renderPeople(list);
      } catch (err) {
        toast(err.message);
      }
    };
    row.append(meta, fBtn, selBtn);
    return row;
  }));
}

$('new-room-btn').onclick = async () => {
  selected = new Map();
  $('selected').textContent = '';
  $('new-title').value = '';
  $('user-search').value = '';
  $('group-mode').checked = false;
  $('create-room-btn').disabled = true;
  $('people-dialog').showModal();
  try {
    friends = await api('/friends');
    renderPeople(friends);
  } catch (e) {
    toast(e.message);
  }
};

$('user-search').oninput = () => {
  clearTimeout($('user-search').timer);
  const v = ++searchVersion;
  $('user-search').timer = setTimeout(async () => {
    try {
      const q = $('user-search').value.trim();
      const res = q ? await api(`/users?q=${encodeURIComponent(q)}`) : friends;
      if (v === searchVersion) renderPeople(res);
    } catch (err) {
      toast(err.message);
    }
  }, 250);
};

$('create-form').onsubmit = async e => {
  e.preventDefault();
  if (!selected.size) return;
  try {
    const created = await api('/rooms', 'POST', {
      kind: selected.size === 1 && !$('group-mode').checked ? 'direct' : 'group',
      title: $('new-title').value.trim(),
      members: [...selected.keys()]
    });
    $('people-dialog').close();
    rooms = await api('/rooms');
    renderRooms();
    const target = rooms.find(r => r.id === created.id);
    if (target) await openRoom(target);
  } catch (err) {
    toast(err.message);
  }
};

$('show-members').onclick = () => {
  $('member-list').replaceChildren(...members.map(p => {
    const row = el('div', 'person-row');
    const meta = el('div', 'person-meta');
    meta.append(el('div', 'person-name', p.name + (p.id === me?.id ? ' (나)' : '')), el('div', 'person-handle', `@${p.handle}`));
    row.append(meta);
    return row;
  }));
  $('members-dialog').showModal();
};

document.querySelectorAll('[data-close-dialog]').forEach(btn => {
  btn.addEventListener('click', () => {
    const id = btn.getAttribute('data-close-dialog');
    if (id && $(id)?.close) $(id).close();
  });
});

updateLoginBtn();
updateSignupUi();
tryAutoSignIn();
