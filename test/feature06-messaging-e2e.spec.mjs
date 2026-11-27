import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { io } from 'socket.io-client';

/**
 * End-to-end tests for FEATURE 06: NFSG Messaging & Calling System.
 * Exercises permissions, assignment chats, Socket.IO real-time messaging,
 * reconnect sync, idempotent retry, cursor pagination, private attachments
 * (image/document/voice note), WebRTC STUN/TURN + call signaling, and push tokens.
 */
const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

const API_URL = (process.env.MOBILE_E2E_API_URL || 'http://127.0.0.1:3001/api').replace(/\/$/, '');
const WS_BASE = API_URL.replace(/\/api$/, '');
const DB_URL = process.env.DATABASE_URL || '';
if (!DB_URL.includes('localhost') && !DB_URL.includes('127.0.0.1')) {
  throw new Error('Refusing to run E2E test: DATABASE_URL must point to localhost / 127.0.0.1');
}

const prisma = new PrismaClient();
let ipSeq = 210;
const nextIp = () => `198.51.100.${++ipSeq}`;

async function api(path, { method = 'GET', body, token, ip, formData, headers = {} } = {}) {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(!formData && body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(ip ? { 'X-Forwarded-For': ip } : {}),
      ...headers,
    },
    ...(formData ? { body: formData } : body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, headers: res.headers, data, rawText: text };
}

async function signInPhoneSms(phoneNumber) {
  const ip = nextIp();
  const lookup = await api('/mobile/auth/lookup', {
    method: 'POST',
    ip,
    body: { mode: 'PHONE', phoneNumber, countryCode: '+234' },
  });
  assert.equal(lookup.status, 201);
  await prisma.mobileOtpChallenge.deleteMany({ where: { identifier: lookup.data.identifier } });
  const req = await api('/mobile/auth/otp/request', {
    method: 'POST',
    ip,
    body: { lookupToken: lookup.data.lookupToken },
  });
  assert.equal(req.status, 201);
  assert.ok(req.data.devCode);
  return api('/mobile/auth/otp/verify', {
    method: 'POST',
    ip,
    body: { challengeId: req.data.challengeId, code: req.data.devCode },
  });
}

async function signInEmail(email) {
  const ip = nextIp();
  const lookup = await api('/mobile/auth/lookup', {
    method: 'POST',
    ip,
    body: { mode: 'EMAIL', email },
  });
  assert.equal(lookup.status, 201);
  await prisma.mobileOtpChallenge.deleteMany({ where: { identifier: lookup.data.identifier } });
  const req = await api('/mobile/auth/otp/request', {
    method: 'POST',
    ip,
    body: { lookupToken: lookup.data.lookupToken },
  });
  assert.equal(req.status, 201);
  return api('/mobile/auth/otp/verify', {
    method: 'POST',
    ip,
    body: { challengeId: req.data.challengeId, code: req.data.devCode },
  });
}

async function ensureOnboarded(loginRes, extra = {}) {
  assert.equal(loginRes.status, 201);
  if (loginRes.data.session.onboarding.complete) {
    return loginRes.data.accessToken;
  }
  const complete = await api('/mobile/me/onboarding/complete', {
    method: 'POST',
    token: loginRes.data.accessToken,
    body: { avatarUrl: 'https://cdn.example.com/test-avatar.jpg', ...extra },
  });
  assert.equal(complete.status, 201);
  assert.equal(complete.data.onboarding.complete, true);
  return loginRes.data.accessToken;
}

function connectSocket(token) {
  return new Promise((resolve, reject) => {
    const sock = io(`${WS_BASE}/messaging`, {
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnection: false,
    });
    const t = setTimeout(() => {
      sock.disconnect();
      reject(new Error('Socket connection timeout'));
    }, 8000);
    sock.on('connection:ready', (readyPayload) => {
      clearTimeout(t);
      resolve({ sock, readyPayload });
    });
    sock.on('auth:error', (err) => {
      clearTimeout(t);
      sock.disconnect();
      reject(new Error(`Socket auth error: ${err?.message || 'unauthorized'}`));
    });
    sock.on('connect_error', (err) => {
      clearTimeout(t);
      sock.disconnect();
      reject(err);
    });
  });
}

function waitForEvent(sock, eventName, predicate = () => true, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      sock.off(eventName, listener);
      reject(new Error(`Timed out waiting for socket event "${eventName}"`));
    }, timeoutMs);
    const listener = (data) => {
      if (predicate(data)) {
        clearTimeout(t);
        sock.off(eventName, listener);
        resolve(data);
      }
    };
    sock.on(eventName, listener);
  });
}

test('FEATURE 06 full messaging, permissions, assignment chat, sockets, attachments & voice calling E2E', async () => {
  // Force local attachment driver on dev test? Notice server already runs with R2 or local;
  // both work end-to-end when signed download URL is fetched.
  await prisma.mobileAccount.deleteMany({ where: { phoneNumber: '+2348133143838' } });
  await prisma.mobileOtpChallenge.deleteMany({ where: { identifier: '+2348133143838' } });

  const aminaLogin = await signInPhoneSms('08031112233');
  const aminaToken = await ensureOnboarded(aminaLogin);
  const aminaAccountId = aminaLogin.data.session.account.id;

  const jamesLogin = await signInPhoneSms('08133143838');
  const jamesToken = await ensureOnboarded(jamesLogin);

  const agentLogin = await signInEmail('agent.tarauni@nfsg.org.ng');
  const agentToken = await ensureOnboarded(agentLogin);
  const agentAccountId = agentLogin.data.session.account.id;

  const lgaLogin = await signInEmail('lga.tarauni@nfsg.org.ng');
  const lgaToken = await ensureOnboarded(lgaLogin);

  const supLogin = await signInEmail('supplier@greenharvest.ng');
  const supToken = await ensureOnboarded(supLogin, {
    fissCertificateUrl: 'https://cdn.example.com/greenharvest-fiss.pdf',
  });

  const adminLogin = await signInEmail('nfsgadmin@gmail.com');
  const adminToken = await ensureOnboarded(adminLogin);

  const [aminaFarmer, halimaFarmer, chineduFarmer, ibrahimAgent, garbaCoord, greenSupplier, superAdmin] =
    await Promise.all([
      prisma.farmer.findUniqueOrThrow({ where: { memberId: 'NFSG/2026/DEMOAMINA01' } }),
      prisma.farmer.findUniqueOrThrow({ where: { memberId: 'NFSG/2026/DEMOHAL004' } }),
      prisma.farmer.findUniqueOrThrow({ where: { memberId: 'NFSG/2026/DEMOCHIN003' } }),
      prisma.wardAgent.findUniqueOrThrow({ where: { agentId: 'NFSG-WARD/2026/DEMO01' } }),
      prisma.lgaCoordinator.findUniqueOrThrow({ where: { coordinatorId: 'NFSG-LGA/2026/DEMO01' } }),
      prisma.supplier.findUniqueOrThrow({ where: { supplierId: 'NFSG-SUP/2026/DEMO01' } }),
      prisma.adminUser.findUniqueOrThrow({ where: { email: 'nfsgadmin@gmail.com' } }),
    ]);

  const chineduSubmittedFarm = await prisma.farm.findFirstOrThrow({
    where: { farmerId: chineduFarmer.id },
  });

  const createdConvoIds = [];

  try {
    // ── 1. Communication Permissions Matrix & Privacy Minimization ───────────

    // Farmer -> Ward Agent (Tarauni): ALLOWED
    const c1 = await api('/mobile/messaging/conversations', {
      method: 'POST',
      token: aminaToken,
      body: { targetEntityType: 'WARD_AGENT', targetEntityId: ibrahimAgent.id },
    });
    assert.equal(c1.status, 201);
    const aminaIbrahimConvoId = c1.data.conversation.id;
    createdConvoIds.push(aminaIbrahimConvoId);
    assert.equal(c1.data.conversation.type, 'FARMER_AGENT');
    // Minimal PII: never expose NIN/VIN/BVN/DOB/phone/email on participant summary
    assert.equal(c1.data.conversation.otherParticipant.phoneNumber, undefined);
    assert.equal(c1.data.conversation.otherParticipant.email, undefined);
    assert.equal(c1.data.conversation.otherParticipant.nin, undefined);

    // Farmer (Edo) -> Approved Ward Agent (Kano): ALLOWED (Farmers can browse & contact any Ward Agent or LGA Coordinator)
    const farmerAnyAgent = await api('/mobile/messaging/conversations', {
      method: 'POST',
      token: jamesToken,
      body: { targetEntityType: 'WARD_AGENT', targetEntityId: ibrahimAgent.id },
    });
    assert.equal(farmerAnyAgent.status, 201);
    createdConvoIds.push(farmerAnyAgent.data.conversation.id);

    // Farmer -> Approved LGA Coordinator: ALLOWED
    const farmerToCoord = await api('/mobile/messaging/conversations', {
      method: 'POST',
      token: aminaToken,
      body: { targetEntityType: 'LGA_COORDINATOR', targetEntityId: garbaCoord.id },
    });
    assert.equal(farmerToCoord.status, 201);
    createdConvoIds.push(farmerToCoord.data.conversation.id);
    assert.equal(farmerToCoord.data.conversation.type, 'FARMER_COORDINATOR');

    // Ward Agent -> Out-of-LGA Farmer (James in Edo): BLOCKED (403)
    const deniedAgentOutOfLga = await api('/mobile/messaging/conversations', {
      method: 'POST',
      token: agentToken,
      body: { targetEntityType: 'FARMER', targetEntityId: (await prisma.farmer.findFirstOrThrow({ where: { state: 'Edo' } })).id },
    });
    assert.equal(deniedAgentOutOfLga.status, 403);

    // Farmer -> Farmer: BLOCKED (403)
    const deniedFarmerToFarmer = await api('/mobile/messaging/conversations', {
      method: 'POST',
      token: aminaToken,
      body: { targetEntityType: 'FARMER', targetEntityId: halimaFarmer.id },
    });
    assert.equal(deniedFarmerToFarmer.status, 403);

    // Ward Agent <-> LGA Coordinator (same LGA Tarauni): ALLOWED
    const c2 = await api('/mobile/messaging/conversations', {
      method: 'POST',
      token: lgaToken,
      body: { targetEntityType: 'WARD_AGENT', targetEntityId: ibrahimAgent.id },
    });
    assert.equal(c2.status, 201);
    createdConvoIds.push(c2.data.conversation.id);
    assert.equal(c2.data.conversation.type, 'AGENT_COORDINATOR');

    // LGA Coordinator -> Farmer within LGA (Tarauni): ALLOWED
    const lgaToFarmer = await api('/mobile/messaging/conversations', {
      method: 'POST',
      token: lgaToken,
      body: { targetEntityType: 'FARMER', targetEntityId: aminaFarmer.id },
    });
    assert.equal(lgaToFarmer.status, 201);
    assert.equal(lgaToFarmer.data.conversation.type, 'FARMER_COORDINATOR');

    // LGA Coordinator -> Farmer outside LGA (Edo): BLOCKED (403)
    const edoFarmer = await prisma.farmer.findFirstOrThrow({ where: { state: 'Edo' } });
    const deniedOutOfLgaFarmer = await api('/mobile/messaging/conversations', {
      method: 'POST',
      token: lgaToken,
      body: { targetEntityType: 'FARMER', targetEntityId: edoFarmer.id },
    });
    assert.equal(deniedOutOfLgaFarmer.status, 403);

    // Safe public profile endpoint hides sensitive PII + Farmer cannot inspect another farmer
    const safeAgentProf = await api(`/mobile/messaging/profiles/WARD_AGENT/${ibrahimAgent.id}`, {
      token: aminaToken,
    });
    assert.equal(safeAgentProf.status, 200);
    assert.equal(safeAgentProf.data.displayName, ibrahimAgent.fullName);
    assert.equal(safeAgentProf.data.phoneNumber, undefined);
    assert.equal(safeAgentProf.data.email, undefined);
    assert.equal(safeAgentProf.data.nin, undefined);
    const deniedFarmerProf = await api(`/mobile/messaging/profiles/FARMER/${halimaFarmer.id}`, {
      token: aminaToken,
    });
    assert.equal(deniedFarmerProf.status, 403);

    // Eligible directory search + Ward Agent LGA farmer search + Avatar update + Contact Sharing
    const farmerSearchDir = await api('/mobile/messaging/contacts/eligible?search=Garba', { token: aminaToken });
    assert.equal(farmerSearchDir.status, 200);
    assert.ok(
      farmerSearchDir.data.groups.some((g) => g.items.some((i) => i.entityType === 'LGA_COORDINATOR')),
    );
    const agentLgaSearch = await api('/mobile/agent/farmers?scope=lga&search=Amina', { token: agentToken });
    assert.equal(agentLgaSearch.status, 200);
    assert.equal(agentLgaSearch.data.items[0].phoneNumber, undefined);

    const avatarPatch = await api('/mobile/me/avatar', {
      method: 'PATCH',
      token: aminaToken,
      body: { avatarUrl: 'https://cdn.example.com/amina-updated.jpg' },
    });
    assert.equal(avatarPatch.status, 200);
    assert.equal(avatarPatch.data.session.account.avatarUrl, 'https://cdn.example.com/amina-updated.jpg');

    // LGA Coordinator shares Ward Agent's contact card with Farmer
    const sharedCardMsg = await api(`/mobile/messaging/conversations/${lgaToFarmer.data.conversation.id}/messages`, {
      method: 'POST',
      token: lgaToken,
      body: {
        kind: 'CONTACT_CARD',
        sharedContact: { entityType: 'WARD_AGENT', entityId: ibrahimAgent.id },
        clientId: 'e2e-share-card-1',
      },
    });
    assert.equal(sharedCardMsg.status, 201);
    assert.equal(sharedCardMsg.data.message.kind, 'CONTACT_CARD');
    assert.equal(sharedCardMsg.data.message.metadata.contact.entityId, ibrahimAgent.id);

    // Organisation (Supplier) -> Farmer cold-initiation: BLOCKED (403)
    const deniedOrgCold = await api('/mobile/messaging/conversations', {
      method: 'POST',
      token: supToken,
      body: { targetEntityType: 'FARMER', targetEntityId: halimaFarmer.id },
    });
    assert.equal(deniedOrgCold.status, 403);

    // Farmer -> Listed Supplier (messagingEnabled=true): ALLOWED, then Supplier replies cleanly
    const c3 = await api('/mobile/messaging/conversations', {
      method: 'POST',
      token: aminaToken,
      body: {
        targetEntityType: 'SUPPLIER',
        targetEntityId: greenSupplier.id,
        initialMessage: 'Hello GreenHarvest, do you have FARO 44 rice seeds in Kano?',
      },
    });
    assert.equal(c3.status, 201);
    const orgConvoId = c3.data.conversation.id;
    createdConvoIds.push(orgConvoId);
    assert.equal(c3.data.conversation.type, 'FARMER_ORGANISATION');

    const supReply = await api(`/mobile/messaging/conversations/${orgConvoId}/messages`, {
      method: 'POST',
      token: supToken,
      body: { kind: 'TEXT', body: 'Yes, FARO 44 bags are available at Sharada Hub.' },
    });
    assert.equal(supReply.status, 201);

    // Supplier disables incoming messaging -> new farmer cannot initiate
    const disableOrg = await api('/mobile/messaging/preferences', {
      method: 'PATCH',
      token: supToken,
      body: { messagingEnabled: false },
    });
    assert.equal(disableOrg.status, 200);
    const deniedDisabledOrg = await api('/mobile/messaging/conversations', {
      method: 'POST',
      token: jamesToken,
      body: { targetEntityType: 'SUPPLIER', targetEntityId: greenSupplier.id },
    });
    assert.equal(deniedDisabledOrg.status, 403);
    await api('/mobile/messaging/preferences', {
      method: 'PATCH',
      token: supToken,
      body: { messagingEnabled: true },
    });

    // Admin Support channel works
    const cAdmin = await api('/mobile/messaging/conversations', {
      method: 'POST',
      token: aminaToken,
      body: { targetEntityType: 'ADMIN', targetEntityId: superAdmin.id },
    });
    assert.equal(cAdmin.status, 201);
    createdConvoIds.push(cAdmin.data.conversation.id);
    assert.equal(cAdmin.data.conversation.type, 'ADMIN_SUPPORT');
    assert.ok((await api('/mobile/messaging/contacts/eligible', { token: adminToken })).status === 200);

    // Non-participant cannot read or post to Amina <-> Ibrahim conversation
    const snoopConvo = await api(`/mobile/messaging/conversations/${aminaIbrahimConvoId}`, { token: jamesToken });
    assert.equal(snoopConvo.status, 403);
    const snoopMsgs = await api(`/mobile/messaging/conversations/${aminaIbrahimConvoId}/messages`, {
      token: jamesToken,
    });
    assert.equal(snoopMsgs.status, 403);
    const snoopPost = await api(`/mobile/messaging/conversations/${aminaIbrahimConvoId}/messages`, {
      method: 'POST',
      token: jamesToken,
      body: { kind: 'TEXT', body: 'Snooping' },
    });
    assert.equal(snoopPost.status, 403);

    // ── 2. Assignment-Linked Conversation + Unlogged Farmer ──────────────────
    const cAssign = await api('/mobile/messaging/conversations', {
      method: 'POST',
      token: agentToken,
      body: {
        targetEntityType: 'FARMER',
        targetEntityId: chineduFarmer.id,
        farmId: chineduSubmittedFarm.id,
        initialMessage: 'Visiting Tarauni Soybean Field tomorrow at 9am.',
      },
    });
    assert.equal(cAssign.status, 201);
    createdConvoIds.push(cAssign.data.conversation.id);
    assert.equal(cAssign.data.conversation.type, 'ASSIGNMENT');
    assert.equal(cAssign.data.conversation.farm.id, chineduSubmittedFarm.id);

    // Mismatched farmId must fail
    const badAssign = await api('/mobile/messaging/conversations', {
      method: 'POST',
      token: agentToken,
      body: {
        targetEntityType: 'FARMER',
        targetEntityId: aminaFarmer.id,
        farmId: chineduSubmittedFarm.id,
      },
    });
    assert.equal(badAssign.status, 404);

    // ── 3. Real-Time Socket.IO, Offline Retry Idempotency, Read Receipts, Catch-up & Pagination ──
    await assert.rejects(() => connectSocket('invalid.jwt.token'));

    const aminaWs = await connectSocket(aminaToken);
    const agentWs = await connectSocket(agentToken);

    try {
      // Presence reflected on inbox list
      const agentInbox = await api('/mobile/messaging/conversations', { token: agentToken });
      assert.equal(agentInbox.status, 200);
      const aminaThread = agentInbox.data.items.find((c) => c.id === aminaIbrahimConvoId);
      assert.ok(aminaThread);
      assert.equal(aminaThread.otherParticipant.online, true);

      // Real-time send with clientId + idempotent retry
      const msgPromise = waitForEvent(
        aminaWs.sock,
        'message:new',
        (m) => m.conversationId === aminaIbrahimConvoId && m.clientId === 'e2e-retry-01',
      );
      const sendAck = await new Promise((resolve) => {
        agentWs.sock.emit(
          'message:send',
          {
            conversationId: aminaIbrahimConvoId,
            kind: 'TEXT',
            body: 'Good morning Amina, confirming today visit.',
            clientId: 'e2e-retry-01',
          },
          resolve,
        );
      });
      assert.equal(sendAck.ok, true);
      const receivedLive = await msgPromise;
      assert.equal(receivedLive.body, 'Good morning Amina, confirming today visit.');
      assert.equal(receivedLive.status, 'DELIVERED');

      // Duplicate retry via REST must deduplicate
      const dupRetry = await api(`/mobile/messaging/conversations/${aminaIbrahimConvoId}/messages`, {
        method: 'POST',
        token: agentToken,
        body: {
          kind: 'TEXT',
          body: 'Good morning Amina, confirming today visit.',
          clientId: 'e2e-retry-01',
        },
      });
      assert.equal(dupRetry.status, 201);
      assert.equal(dupRetry.data.deduplicated, true);
      assert.equal(dupRetry.data.message.id, sendAck.message.id);

      // Read receipt triggers real-time update back to sender
      const readEvtPromise = waitForEvent(
        agentWs.sock,
        'conversation:read',
        (evt) => evt.conversationId === aminaIbrahimConvoId && evt.byAccountId === aminaAccountId,
      );
      aminaWs.sock.emit('conversation:read', { conversationId: aminaIbrahimConvoId });
      await readEvtPromise;

      const afterReadPage = await api(`/mobile/messaging/conversations/${aminaIbrahimConvoId}/messages?limit=5`, {
        token: agentToken,
      });
      assert.equal(afterReadPage.status, 200);
      assert.equal(afterReadPage.data.items[0].status, 'READ');

      // Reconnect catch-up + Cursor pagination (35 messages, page size 15)
      const beforeDisconnect = new Date().toISOString();
      aminaWs.sock.disconnect();
      await new Promise((r) => setTimeout(r, 80));

      for (let i = 1; i <= 35; i++) {
        const res = await api(`/mobile/messaging/conversations/${aminaIbrahimConvoId}/messages`, {
          method: 'POST',
          token: agentToken,
          body: { kind: 'TEXT', body: `Bulk sync msg #${String(i).padStart(2, '0')}`, clientId: `pg-${i}` },
        });
        assert.equal(res.status, 201);
      }

      const aminaWsReconnected = await connectSocket(aminaToken);
      try {
        const catchup = await new Promise((resolve) => {
          aminaWsReconnected.sock.emit('sync:catchup', { since: beforeDisconnect }, resolve);
        });
        assert.equal(catchup.ok, true);
        assert.ok(catchup.messages.length >= 35);
      } finally {
        aminaWsReconnected.sock.disconnect();
      }

      // Paginate 3 pages of 15 (total = 36 messages) with zero duplicate IDs
      const p1 = await api(`/mobile/messaging/conversations/${aminaIbrahimConvoId}/messages?limit=15`, {
        token: aminaToken,
      });
      assert.equal(p1.status, 200);
      assert.equal(p1.data.items.length, 15);
      assert.equal(p1.data.hasMore, true);
      assert.ok(p1.data.nextCursor);

      const p2 = await api(
        `/mobile/messaging/conversations/${aminaIbrahimConvoId}/messages?limit=15&cursor=${encodeURIComponent(p1.data.nextCursor)}`,
        { token: aminaToken },
      );
      assert.equal(p2.status, 200);
      assert.equal(p2.data.items.length, 15);
      assert.equal(p2.data.hasMore, true);

      const p3 = await api(
        `/mobile/messaging/conversations/${aminaIbrahimConvoId}/messages?limit=15&cursor=${encodeURIComponent(p2.data.nextCursor)}`,
        { token: aminaToken },
      );
      assert.equal(p3.status, 200);
      assert.equal(p3.data.items.length, 6);
      assert.equal(p3.data.hasMore, false);

      const allIds = [...p1.data.items, ...p2.data.items, ...p3.data.items].map((m) => m.id);
      assert.equal(new Set(allIds).size, 36);

      // Logout + Login persistence verification
      const aminaRelogin = await signInPhoneSms('08031112233');
      assert.equal(aminaRelogin.status, 201);
      const persistedPage = await api(`/mobile/messaging/conversations/${aminaIbrahimConvoId}/messages?limit=5`, {
        token: aminaRelogin.data.accessToken,
      });
      assert.equal(persistedPage.status, 200);
      assert.equal(persistedPage.data.items[0].body, 'Bulk sync msg #35');

      // ── 4. Private Attachments (Image + PDF + Voice Note) & Range Download ──
      const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
      const pngForm = new FormData();
      pngForm.append('kind', 'IMAGE');
      pngForm.append('file', new Blob([pngBytes], { type: 'image/png' }), 'farm-photo.png');
      const imgUp = await api(`/mobile/messaging/conversations/${aminaIbrahimConvoId}/attachments`, {
        method: 'POST',
        token: aminaToken,
        formData: pngForm,
      });
      assert.equal(imgUp.status, 201);
      assert.equal(imgUp.data.kind, 'IMAGE');
      assert.ok(imgUp.data.downloadUrl.includes('/attachments/'));

      const m4aBytes = Buffer.from('00000018667479704d344120000000004d3441206d703432', 'hex');
      const audioForm = new FormData();
      audioForm.append('kind', 'VOICE_NOTE');
      audioForm.append('durationMs', '4200');
      audioForm.append('file', new Blob([m4aBytes], { type: 'audio/mp4' }), 'note.m4a');
      const audioUp = await api(`/mobile/messaging/conversations/${aminaIbrahimConvoId}/attachments`, {
        method: 'POST',
        token: agentToken,
        formData: audioForm,
      });
      assert.equal(audioUp.status, 201);
      assert.equal(audioUp.data.kind, 'VOICE_NOTE');
      assert.equal(audioUp.data.durationMs, 4200);

      // Unauthorized mime type rejected
      const badForm = new FormData();
      badForm.append('file', new Blob([Buffer.from('MZ90')], { type: 'application/x-msdownload' }), 'bad.exe');
      const badUp = await api(`/mobile/messaging/conversations/${aminaIbrahimConvoId}/attachments`, {
        method: 'POST',
        token: aminaToken,
        formData: badForm,
      });
      assert.equal(badUp.status, 400);

      // Send voice note message + verify participant downloads + unauthorized user gets 403
      const voiceMsg = await api(`/mobile/messaging/conversations/${aminaIbrahimConvoId}/messages`, {
        method: 'POST',
        token: agentToken,
        body: { kind: 'VOICE_NOTE', attachmentId: audioUp.data.id, clientId: 'vn-1' },
      });
      assert.equal(voiceMsg.status, 201);
      assert.equal(voiceMsg.data.message.attachment.id, audioUp.data.id);

      // Sender cannot use another user's uploaded attachment
      const stealAttempt = await api(`/mobile/messaging/conversations/${aminaIbrahimConvoId}/messages`, {
        method: 'POST',
        token: agentToken,
        body: { kind: 'IMAGE', attachmentId: imgUp.data.id },
      });
      assert.equal(stealAttempt.status, 403);

      // Signed download returns 200 & byte range returns 206
      const signedPath = voiceMsg.data.message.attachment.downloadUrl.replace(/^\/api/, '');
      const dlFull = await fetch(`${API_URL}${signedPath}`);
      assert.equal(dlFull.status, 200);
      const dlRange = await fetch(`${API_URL}${signedPath}`, { headers: { Range: 'bytes=0-7' } });
      assert.equal(dlRange.status, 206);

      // Unrelated account Bearer token trying direct attachment path -> 403
      const baseAttPath = signedPath.split('?')[0];
      const dlForbidden = await api(baseAttPath, { token: jamesToken });
      assert.equal(dlForbidden.status, 403);

      // ── 5. Voice Calling (STUN/TURN, Signaling, History) & Push Tokens ─────
      const ice = await api('/mobile/messaging/calls/ice-servers', { token: aminaToken });
      assert.equal(ice.status, 200);
      assert.ok(Array.isArray(ice.data.iceServers) && ice.data.iceServers.length >= 1);

      const aminaWs2 = await connectSocket(aminaToken);
      try {
        const incomingPromise = waitForEvent(
          aminaWs2.sock,
          'call:incoming',
          (c) => c.conversationId === aminaIbrahimConvoId && c.caller.accountId === agentAccountId,
        );
        const callInit = await api('/mobile/messaging/calls', {
          method: 'POST',
          token: agentToken,
          body: { conversationId: aminaIbrahimConvoId },
        });
        assert.equal(callInit.status, 201);
        const callId = callInit.data.call.id;
        const incomingEvt = await incomingPromise;
        assert.equal(incomingEvt.callId, callId);

        // Unauthorized third-party cannot accept someone else's call
        const hijackedAccept = await api(`/mobile/messaging/calls/${callId}/accept`, {
          method: 'POST',
          token: jamesToken,
        });
        assert.equal(hijackedAccept.status, 403);

        // WebRTC SDP offer/answer relay over authenticated Socket.IO
        const offerRelayed = waitForEvent(aminaWs2.sock, 'call:offer', (o) => o.callId === callId);
        agentWs.sock.emit('call:offer', { callId, sdp: { type: 'offer', sdp: 'v=0\r\n' } });
        assert.equal((await offerRelayed).sdp.type, 'offer');

        const acceptCall = await api(`/mobile/messaging/calls/${callId}/accept`, {
          method: 'POST',
          token: aminaToken,
        });
        assert.equal(acceptCall.status, 201);

        await new Promise((r) => setTimeout(r, 1100));
        const endCall = await api(`/mobile/messaging/calls/${callId}/end`, {
          method: 'POST',
          token: agentToken,
          body: { reason: 'completed' },
        });
        assert.equal(endCall.status, 201);
        assert.equal(endCall.data.call.status, 'ENDED');
        assert.ok(endCall.data.call.durationSec >= 1);

        const history = await api('/mobile/messaging/calls/history', { token: aminaToken });
        assert.equal(history.status, 200);
        const foundCall = history.data.items.find((c) => c.id === callId);
        assert.ok(foundCall);
        assert.equal(foundCall.status, 'ENDED');

        // Rejected call test
        const call2Init = await api('/mobile/messaging/calls', {
          method: 'POST',
          token: agentToken,
          body: { conversationId: aminaIbrahimConvoId },
        });
        assert.equal(call2Init.status, 201);
        const rejectRes = await api(`/mobile/messaging/calls/${call2Init.data.call.id}/reject`, {
          method: 'POST',
          token: aminaToken,
        });
        assert.equal(rejectRes.status, 201);
        assert.equal(rejectRes.data.call.status, 'REJECTED');
      } finally {
        aminaWs2.sock.disconnect();
      }

      // Push token register & unregister
      const tokReg = await api('/mobile/messaging/push-tokens', {
        method: 'POST',
        token: aminaToken,
        body: {
          token: 'ExponentPushToken[e2e-test-token-123456]',
          provider: 'EXPO',
          platform: 'android',
          deviceName: 'Pixel-Test',
        },
      });
      assert.equal(tokReg.status, 201);
      const tokDel = await api('/mobile/messaging/push-tokens', {
        method: 'DELETE',
        token: aminaToken,
        body: { token: 'ExponentPushToken[e2e-test-token-123456]' },
      });
      assert.equal(tokDel.status, 200);

      // Unread summary (incl. news & insights counters) & audit logs present
      const summary = await api('/mobile/messaging/unread-summary', { token: aminaToken });
      assert.equal(summary.status, 200);
      assert.equal(typeof summary.data.total, 'number');
      assert.equal(typeof summary.data.unreadNews, 'number');
      assert.equal(typeof summary.data.unreadInsights, 'number');

      // LGA Coordinator assigns Ward Agent to Farmer -> live notification:new & MobileNotification
      const aminaWsAssign = await connectSocket(aminaToken);
      try {
        const assignNotifPromise = waitForEvent(
          aminaWsAssign.sock,
          'notification:new',
          (n) => n.type === 'AGENT_ASSIGNED' && n.data?.wardAgentId === ibrahimAgent.id,
        );
        const assignRes = await api(`/mobile/lga/farmers/${aminaFarmer.id}/assign-agent`, {
          method: 'POST',
          token: lgaToken,
          body: { wardAgentId: ibrahimAgent.id, note: 'Assigned for verification follow-up' },
        });
        assert.equal(assignRes.status, 201);
        assert.equal(assignRes.data.assignment.wardAgentId, ibrahimAgent.id);
        const pushedNotif = await assignNotifPromise;
        assert.equal(pushedNotif.type, 'AGENT_ASSIGNED');
      } finally {
        aminaWsAssign.sock.disconnect();
      }
      await prisma.farmerAgentAssignment.deleteMany({ where: { farmerId: aminaFarmer.id } });

      const auditCount = await prisma.messagingAuditLog.count({
        where: { conversationId: aminaIbrahimConvoId },
      });
      assert.ok(auditCount >= 3);
    } finally {
      aminaWs.sock.disconnect();
      agentWs.sock.disconnect();
    }
  } finally {
    if (createdConvoIds.length) {
      await prisma.conversation.deleteMany({ where: { id: { in: createdConvoIds } } });
      await prisma.messagingAuditLog.deleteMany({ where: { conversationId: { in: createdConvoIds } } });
    }
    await prisma.mobileAccount.deleteMany({ where: { phoneNumber: '+2348133143838' } });
    await prisma.mobileOtpChallenge.deleteMany({ where: { identifier: '+2348133143838' } });
  }
});

test.after(async () => {
  await prisma.$disconnect();
});
