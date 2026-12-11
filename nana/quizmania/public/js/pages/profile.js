import { api, upload } from '../api.js';
import { html, render, $, avatar, formValues, showErrors, busy, toast, toastError, confirmDialog, fmtDate, timeAgo, errorBox, pct } from '../ui.js';
import { state, setUser, go } from '../app.js';

export async function profile({ main }) {
  let settings, sessions, achievements;
  try { [settings, sessions, achievements] = await Promise.all([api.get('/me/settings'), api.get('/auth/sessions'), api.get('/me/achievements')]); } catch (e) { render(main, errorBox(e)); return; }
  const draw = () => {
    const u = state.user;
    render(main, html`<div class="container narrow">
      <div class="page-head"><div><h1>Profile &amp; settings</h1></div><a class="btn secondary" href="#/users/${u.id}">View public profile</a></div>

      <div class="card"><h2>Profile</h2>
        <div class="row">${avatar(u, 'lg')}<div><input type="file" id="avatarFile" accept="image/png,image/jpeg,image/gif,image/webp" hidden>
          <button class="btn secondary small" id="avatarBtn">Change picture</button> ${u.avatarUrl ? html`<button class="link-btn danger small" id="avatarDel">Remove</button>` : ''}<div class="small muted">PNG, JPEG, GIF or WebP, up to 2 MB.</div></div></div>
        <form id="pf" class="mt" novalidate><div class="alert error form-error" hidden></div>
          <div class="form-row"><div class="field"><label for="pn">Full name</label><input id="pn" name="displayName" maxlength="60" value="${u.displayName}"></div>
          <div class="field"><label for="pu">Username</label><input id="pu" name="username" maxlength="30" value="${u.username}"></div></div>
          <div class="field"><label for="pb">About you</label><textarea id="pb" name="bio" maxlength="300">${u.bio}</textarea></div>
          <button class="btn" type="submit">Save profile</button></form>
      </div>

      <div class="card"><h2>Privacy and preferences</h2>
        <form id="sf" novalidate><div class="alert error form-error" hidden></div>
          <div class="field"><label for="pv">Who can see your profile, results and achievements</label><select id="pv" name="profileVisibility">${[['everyone', 'Everyone'], ['friends', 'Friends only'], ['nobody', 'Only me']].map(([v, l]) => html`<option value="${v}" ${settings.profileVisibility === v ? 'selected' : ''}>${l}</option>`)}</select></div>
          <label class="check"><input type="checkbox" name="showOnLeaderboard" ${settings.showOnLeaderboard ? 'checked' : ''}> Show me on the public leaderboard</label>
          <label class="check"><input type="checkbox" name="shareActivity" ${settings.shareActivity ? 'checked' : ''}> Share my study activity with friends</label>
          <label class="check"><input type="checkbox" name="allowFriendRequests" ${settings.allowFriendRequests ? 'checked' : ''}> Allow friend requests</label>
          <div class="field mt"><label for="dm">Default examination length (minutes)</label><input id="dm" name="examDefaultMinutes" type="number" min="1" max="600" value="${settings.examDefaultMinutes}"></div>
          <button class="btn" type="submit">Save settings</button></form>
      </div>

      <div class="card"><h2>Achievements</h2>${achievements.length ? html`<ul class="list-plain">${achievements.map(a => html`<li class="row between"><span>${a.title}</span><span class="small muted">${fmtDate(a.earnedAt)}</span></li>`)}</ul>` : html`<p class="muted mb0">Achievements are earned by completing examinations, studying regularly and winning challenges.</p>`}</div>

      <div class="card"><h2>Email and password</h2>
        <p>Email: <strong>${u.email}</strong> ${u.emailVerified ? html`<span class="badge ok">Confirmed</span>` : html`<span class="badge warn">Not confirmed</span> <button class="link-btn" id="resend">Send confirmation email</button>`}</p>
        <form id="cpf" novalidate><div class="alert error form-error" hidden></div>
          <div class="form-row"><div class="field"><label for="cp1">Current password</label><input id="cp1" name="currentPassword" type="password" autocomplete="current-password"></div>
          <div class="field"><label for="cp2">New password</label><input id="cp2" name="newPassword" type="password" autocomplete="new-password" minlength="8"></div></div>
          <button class="btn secondary" type="submit">Change password</button><div class="hint small muted">Changing your password signs you out on your other devices.</div></form>
      </div>

      <div class="card"><h2>Signed-in devices</h2><table class="table"><tbody>${sessions.map(s => html`<tr><td>${s.userAgent || 'Unknown device'}<div class="small muted">${s.ip || ''} · last active ${timeAgo(s.lastSeenAt)}</div></td><td class="right">${s.current ? html`<span class="badge ok">This device</span>` : html`<button class="link-btn danger" data-revoke="${s.id}">Sign out</button>`}</td></tr>`)}</tbody></table></div>

      <div class="card"><h2>Delete account</h2><p>This permanently deletes your account, courses, uploaded files, notes, examination results and messages.</p>
        <form id="df" novalidate><div class="alert error form-error" hidden></div>
          <div class="form-row"><div class="field"><label for="dp">Password</label><input id="dp" name="password" type="password" autocomplete="current-password"></div>
          <div class="field"><label for="dc">Type DELETE to confirm</label><input id="dc" name="confirm" autocomplete="off"></div></div>
          <button class="btn danger" type="submit">Delete my account</button></form>
      </div>
    </div>`);
  };
  draw();

  main.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    busy(f.querySelector('button[type=submit]'), async () => {
      showErrors(f, null);
      try {
        if (f.id === 'pf') { const r = await api.patch('/me', formValues(f)); setUser(r.user); draw(); toast('Profile saved.', 'success'); }
        if (f.id === 'sf') { settings = await api.patch('/me/settings', formValues(f)); toast('Settings saved.', 'success'); }
        if (f.id === 'cpf') { await api.post('/auth/change-password', formValues(f)); f.reset(); sessions = await api.get('/auth/sessions'); draw(); toast('Password changed.', 'success'); }
        if (f.id === 'df') {
          if (!(await confirmDialog('Delete your account and all of your data now? This cannot be undone.', { danger: true, confirmLabel: 'Delete everything' }))) return;
          await api.post('/me/delete', formValues(f));
          setUser(null); toast('Your account has been deleted.'); go('#/');
        }
      } catch (err) { showErrors(f, err); }
    });
  });
  main.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.id === 'avatarBtn') $('#avatarFile', main).click();
    if (t.id === 'avatarDel') { try { await api.del('/me/avatar'); setUser({ ...state.user, avatarUrl: null }); draw(); } catch (err) { toastError(err); } }
    if (t.id === 'resend') busy(t, async () => { try { await api.post('/auth/resend-verification'); toast('Confirmation email sent.', 'success'); } catch (err) { toastError(err); } });
    if (t.dataset.revoke) { try { await api.del(`/auth/sessions/${t.dataset.revoke}`); sessions = sessions.filter(s => String(s.id) !== t.dataset.revoke); draw(); } catch (err) { toastError(err); } }
  });
  main.addEventListener('change', async (e) => {
    if (e.target.id !== 'avatarFile' || !e.target.files[0]) return;
    const file = e.target.files[0];
    if (file.size > 2 * 1024 * 1024) { toast('The picture must be 2 MB or smaller.', 'error'); return; }
    try { const r = await upload('/me/avatar', file); setUser({ ...state.user, avatarUrl: r.avatarUrl }); draw(); toast('Picture updated.', 'success'); }
    catch (err) { toastError(err); }
  });
}

export async function publicProfile({ main, params }) {
  let p;
  try { p = await api.get(`/users/${params.id}`); } catch (e) { render(main, errorBox(e)); return; }
  render(main, html`<div class="container narrow">
    <div class="card"><div class="row">${avatar(p.restricted ? { displayName: p.displayName } : p, 'lg')}<div><h1 class="mb0">${p.displayName}</h1><div class="muted">@${p.username}</div></div></div>
      ${p.relation === 'none' ? html`<div class="mt"><button class="btn" id="addFriend">Add friend</button></div>` : p.relation === 'request_received' ? html`<div class="mt"><a class="btn" href="#/friends">Respond to friend request</a></div>` : p.relation === 'request_sent' ? html`<p class="muted mt mb0">Friend request sent.</p>` : ''}
    </div>
    ${p.restricted ? html`<div class="alert info">This student keeps their profile private.</div>` : html`
      ${p.bio ? html`<div class="card"><h2>About</h2><p class="mb0">${p.bio}</p></div>` : ''}
      <div class="grid grid-3"><div class="card"><div class="stat">${p.stats.examsCompleted}</div><div class="stat-label">Examinations completed</div></div>
        <div class="card"><div class="stat">${pct(p.stats.averagePercent)}</div><div class="stat-label">Average score</div></div>
        <div class="card"><div class="stat">${p.stats.points}</div><div class="stat-label">Leaderboard points</div></div></div>
      <div class="card"><h2>Achievements</h2>${p.achievements.length ? html`<ul>${p.achievements.map(a => html`<li>${a.title}</li>`)}</ul>` : html`<p class="muted mb0">None yet.</p>`}</div>
      ${p.activity ? html`<div class="card"><h2>Recent activity</h2>${p.activity.length ? html`<ul class="list-plain">${p.activity.map(a => html`<li>${a.text} <span class="small muted">${timeAgo(a.createdAt)}</span></li>`)}</ul>` : html`<p class="muted mb0">No activity yet.</p>`}</div>` : ''}
      <p class="small muted">Member since ${fmtDate(p.joinedAt)}</p>`}
  </div>`);
  $('#addFriend', main)?.addEventListener('click', (e) => busy(e.target, async () => {
    try { await api.post('/friends/requests', { userId: p.id }); toast('Friend request sent.', 'success'); e.target.remove(); } catch (err) { toastError(err); }
  }));
}
