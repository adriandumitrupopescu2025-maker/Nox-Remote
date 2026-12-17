const mqttClientLib = window.mqtt;

const MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt'
];
const TOPIC_PREFIX = 'nox-remote/v1/peer/';

const rtcConfig = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun3.l.google.com:19302' },
    { urls: 'stun:stun4.l.google.com:19302' },
    { urls: 'stun:stun.ekiga.net' },
    { urls: 'stun:stun.ideasip.com' }
  ]
};

let mqttClient = null;
let peerConnection = null;
let inputChannel = null;
let myRawId = '';
let targetHostId = null;
let pendingAuthTargetId = null;
let pendingCandidates = [];
let lastMoveSent = 0;
let lastWheelSent = 0;
let isPointerDown = false;
let activePointerId = null;
let activeButton = 'left';

// Gesturi touch cu 1 deget (tap = click stânga, long-press = click dreapta, drag = mutare cursor)
let longPressTimer = null;
let longPressTriggered = false;
let touchStartX = 0;
let touchStartY = 0;
let touchStartTime = 0;
let touchMoved = false;
const LONG_PRESS_MS = 480;
const TAP_MAX_MS = 280;
const TOUCH_MOVE_THRESHOLD = 10;

// Zoom / pan cu 2 degete
let zoomScale = 1;
let zoomPanX = 0;
let zoomPanY = 0;
let multiTouchActive = false;
const activeTouches = new Map();
let pinchStartDist = 0;
let pinchStartScale = 1;
let pinchStartMidX = 0;
let pinchStartMidY = 0;
let pinchStartPanX = 0;
let pinchStartPanY = 0;

const elMyId = document.getElementById('my-id');
const elTargetId = document.getElementById('target-id');
const elTargetPass = document.getElementById('target-pass');
const btnConnect = document.getElementById('btn-connect');
const btnDisconnect = document.getElementById('btn-disconnect');
const btnToggleSidebar = document.getElementById('btn-toggle-sidebar');
const remoteVideo = document.getElementById('remote-video');
const placeholder = document.getElementById('placeholder');
const elMqttStatus = document.getElementById('mqtt-status');
const elWebrtcStatus = document.getElementById('webrtc-status');

function clearLongPressTimer() {
  if (longPressTimer !== null) {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  }
}

function clampPan() {
  if (zoomScale <= 1) {
    zoomScale = 1;
    zoomPanX = 0;
    zoomPanY = 0;
    return;
  }
  const rect = remoteVideo.getBoundingClientRect();
  const maxX = Math.max(0, (rect.width * (zoomScale - 1)) / 2 + 80);
  const maxY = Math.max(0, (rect.height * (zoomScale - 1)) / 2 + 80);
  zoomPanX = Math.max(-maxX, Math.min(maxX, zoomPanX));
  zoomPanY = Math.max(-maxY, Math.min(maxY, zoomPanY));
}

function applyVideoTransform() {
  clampPan();
  remoteVideo.style.transform = `translate3d(${zoomPanX}px, ${zoomPanY}px, 0) scale(${zoomScale})`;
}

function resetZoom() {
  zoomScale = 1;
  zoomPanX = 0;
  zoomPanY = 0;
  multiTouchActive = false;
  activeTouches.clear();
  pinchStartDist = 0;
  applyVideoTransform();
}

function getOrCreateViewerId() {
  const storageKey = 'nox_viewer_raw_id';
  let id = localStorage.getItem(storageKey);
  if (!id || !/^\d{9}$/.test(id)) {
    id = String(Math.floor(100000000 + Math.random() * 900000000));
    localStorage.setItem(storageKey, id);
  }
  return id;
}

function formatId(rawId) {
  return rawId.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3');
}

function updateStatusBadge(element, state, text) {
  if (!element) return;
  element.className = `status-badge status-${state}`;
  const textEl = element.querySelector('.status-text');
  if (textEl) textEl.innerText = text;
}

function setMqttStatus(state, text) {
  updateStatusBadge(elMqttStatus, state, text);
}

function setWebrtcStatus(state, text) {
  updateStatusBadge(elWebrtcStatus, state, text);
}

function setSidebarHidden(hidden) {
  document.body.classList.toggle('sidebar-hidden', hidden);
}

function setSessionActiveUI(active) {
  btnDisconnect.style.display = active ? 'block' : 'none';
  btnConnect.disabled = active;
  elTargetId.disabled = active;
  elTargetPass.disabled = active;
}

function isPeerConnected() {
  if (!peerConnection) return false;
  return (
    peerConnection.connectionState === 'connected' ||
    peerConnection.iceConnectionState === 'connected' ||
    peerConnection.iceConnectionState === 'completed'
  );
}

function canSendRemoteInput() {
  return !document.hidden && Boolean(targetHostId) && isPeerConnected();
}

function sendSignalMessage(peerId, payload) {
  if (!mqttClient || !mqttClient.connected || !peerId) return;
  mqttClient.publish(`${TOPIC_PREFIX}${peerId}`, JSON.stringify(payload), { qos: 0 });
}

function disconnectSession(notifyPeer = true, statusMessage = 'Așteptare conexiune...') {
  const peerToNotify = targetHostId;

  if (notifyPeer && peerToNotify) {
    sendSignalMessage(peerToNotify, {
      type: 'disconnect',
      senderId: myRawId
    });
  }

  if (inputChannel) {
    try { inputChannel.close(); } catch (e) {}
    inputChannel = null;
  }

  if (peerConnection) {
    try {
      peerConnection.onconnectionstatechange = null;
      peerConnection.oniceconnectionstatechange = null;
      peerConnection.onicecandidate = null;
      peerConnection.ontrack = null;
      peerConnection.close();
    } catch (e) {}
    peerConnection = null;
  }

  clearLongPressTimer();
  longPressTriggered = false;
  touchStartX = 0;
  touchStartY = 0;
  touchStartTime = 0;
  touchMoved = false;

  targetHostId = null;
  pendingAuthTargetId = null;
  pendingCandidates = [];
  lastMoveSent = 0;
  lastWheelSent = 0;
  isPointerDown = false;
  activePointerId = null;
  activeButton = 'left';
  resetZoom();

  remoteVideo.srcObject = null;
  remoteVideo.style.display = 'none';
  placeholder.style.display = 'block';
  placeholder.innerText = statusMessage;

  setWebrtcStatus('idle', 'Inactiv');
  setSessionActiveUI(false);
  setSidebarHidden(false);
}

function connectSignalingBroker() {
  if (!mqttClientLib || typeof mqttClientLib.connect !== 'function') {
    setMqttStatus('err', 'Lipsește mqtt.min.js');
    return;
  }

  if (mqttClient) {
    try { mqttClient.end(true); } catch (e) {}
  }

  setMqttStatus('warn', 'Conectare (EMQX)...');
  const clientId = `nox_v_${myRawId}_${Math.random().toString(16).slice(2, 8)}`;
  mqttClient = mqttClientLib.connect(MQTT_BROKERS[0], {
    clientId,
    clean: true,
    reconnectPeriod: 3000,
    connectTimeout: 8000
  });

  mqttClient.on('connect', () => {
    mqttClient.subscribe(`${TOPIC_PREFIX}${myRawId}`, { qos: 0 }, (err) => {
      setMqttStatus(err ? 'err' : 'ok', err ? 'Eroare abonare' : 'Online (EMQX)');
    });
  });

  mqttClient.on('reconnect', () => setMqttStatus('warn', 'Reconectare (EMQX)...'));
  mqttClient.on('close', () => setMqttStatus('err', 'Deconectat'));
  mqttClient.on('error', () => setMqttStatus('err', 'Eroare broker'));

  mqttClient.on('message', async (_topic, raw) => {
    let data;
    try {
      data = JSON.parse(raw.toString());
    } catch (e) {
      return;
    }

    if (data.type === 'disconnect') {
      if (data.senderId && data.senderId === targetHostId) {
        disconnectSession(false, 'Partenerul a închis conexiunea.');
      }
      return;
    }

    if (data.type === 'auth-response') {
      if (!data.success) {
        alert(`Eroare: ${data.error || 'Autentificare respinsă'}`);
        placeholder.innerText = 'Așteptare conexiune...';
        targetHostId = null;
        setWebrtcStatus('err', 'Autentificare eșuată');
        setSessionActiveUI(false);
      } else {
        targetHostId = pendingAuthTargetId || data.targetId;
        pendingAuthTargetId = null;
        placeholder.innerText = 'Autentificat! Se inițiază apelul P2P...';
        setWebrtcStatus('warn', 'Negociere P2P...');
        await startViewerCall(targetHostId);
      }
      return;
    }

    if (data.signal && data.senderId) {
      if (data.signal.type === 'answer') {
        placeholder.innerText = 'Se conectează fluxul video...';
        setWebrtcStatus('warn', 'Conectare ICE...');
        await peerConnection.setRemoteDescription(new RTCSessionDescription(data.signal));
        await processPendingCandidates();
      } else if (data.signal.candidate) {
        await addIceCandidateSafely(data.signal.candidate);
      }
    }
  });
}

async function addIceCandidateSafely(candidateData) {
  const candidate = new RTCIceCandidate(candidateData);
  if (peerConnection && peerConnection.remoteDescription && peerConnection.remoteDescription.type) {
    try {
      await peerConnection.addIceCandidate(candidate);
    } catch (e) {}
  } else {
    pendingCandidates.push(candidate);
  }
}

async function processPendingCandidates() {
  while (pendingCandidates.length > 0) {
    const candidate = pendingCandidates.shift();
    try {
      await peerConnection.addIceCandidate(candidate);
    } catch (e) {}
  }
}

function sendRemoteInput(input) {
  if (!canSendRemoteInput()) return;
  if (!inputChannel || inputChannel.readyState !== 'open') return;
  inputChannel.send(JSON.stringify({
    type: 'remote-input',
    input
  }));
}

function sendClickAt(coords, button) {
  if (!coords || !canSendRemoteInput()) return;
  sendRemoteInput({ action: 'mousemove', x: coords.x, y: coords.y });
  sendRemoteInput({ action: 'mousedown', button, x: coords.x, y: coords.y });
  sendRemoteInput({ action: 'mouseup', button, x: coords.x, y: coords.y });
}

function getNormalizedCoordinates(clientX, clientY) {
  if (document.hidden) return null;

  const rect = remoteVideo.getBoundingClientRect();
  const videoWidth = remoteVideo.videoWidth || 0;
  const videoHeight = remoteVideo.videoHeight || 0;

  if (rect.width <= 1 || rect.height <= 1 || videoWidth <= 0 || videoHeight <= 0) {
    return null;
  }

  const scale = Math.min(rect.width / videoWidth, rect.height / videoHeight);
  const actualWidth = videoWidth * scale;
  const actualHeight = videoHeight * scale;

  if (actualWidth <= 0 || actualHeight <= 0) return null;

  const offsetX = (rect.width - actualWidth) / 2;
  const offsetY = (rect.height - actualHeight) / 2;

  const clickX = clientX - rect.left - offsetX;
  const clickY = clientY - rect.top - offsetY;

  const x = Math.max(0, Math.min(1, clickX / actualWidth));
  const y = Math.max(0, Math.min(1, clickY / actualHeight));

  return { x, y };
}

function releasePointerHold(e) {
  if (!isPointerDown) return;
  if (activePointerId !== null && e.pointerId !== undefined && e.pointerId !== activePointerId) {
    return;
  }

  const coords = getNormalizedCoordinates(e.clientX, e.clientY);
  if (coords && canSendRemoteInput()) {
    sendRemoteInput({ action: 'mousemove', x: coords.x, y: coords.y });
    sendRemoteInput({ action: 'mouseup', button: activeButton, x: coords.x, y: coords.y });
  } else if (canSendRemoteInput()) {
    sendRemoteInput({ action: 'mouseup', button: activeButton });
  }

  if (activePointerId !== null) {
    try {
      if (remoteVideo.hasPointerCapture && remoteVideo.hasPointerCapture(activePointerId)) {
        remoteVideo.releasePointerCapture(activePointerId);
      }
    } catch (err) {}
  }

  isPointerDown = false;
  activePointerId = null;
  activeButton = 'left';
}

function initPinchState() {
  const pts = Array.from(activeTouches.values());
  if (pts.length < 2) return;
  const [p1, p2] = pts;
  pinchStartDist = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
  pinchStartScale = zoomScale;
  pinchStartMidX = (p1.x + p2.x) / 2;
  pinchStartMidY = (p1.y + p2.y) / 2;
  pinchStartPanX = zoomPanX;
  pinchStartPanY = zoomPanY;
}

function setupInputListeners() {
  document.addEventListener('selectstart', (e) => {
    if (document.body.classList.contains('sidebar-hidden') || remoteVideo.contains(e.target)) {
      e.preventDefault();
    }
  }, { passive: false });

  remoteVideo.addEventListener('dragstart', (e) => {
    e.preventDefault();
  });

  remoteVideo.addEventListener('contextmenu', (e) => {
    e.preventDefault();
  });

  remoteVideo.addEventListener('pointerdown', (e) => {
    if (!canSendRemoteInput()) return;
    e.preventDefault();

    if (e.pointerType === 'touch') {
      activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (activeTouches.size >= 2) {
        multiTouchActive = true;
        clearLongPressTimer();
        longPressTriggered = false;
        isPointerDown = false;
        activePointerId = null;
        initPinchState();
        return;
      }

      if (multiTouchActive) return;

      const coords = getNormalizedCoordinates(e.clientX, e.clientY);
      if (!coords) return;

      touchStartX = e.clientX;
      touchStartY = e.clientY;
      touchStartTime = Date.now();
      touchMoved = false;
      longPressTriggered = false;
      activePointerId = e.pointerId;
      isPointerDown = true;

      clearLongPressTimer();
      longPressTimer = setTimeout(() => {
        longPressTimer = null;
        if (!touchMoved && !multiTouchActive && activeTouches.size === 1 && canSendRemoteInput()) {
          longPressTriggered = true;
          sendClickAt(coords, 'right');
        }
      }, LONG_PRESS_MS);

      sendRemoteInput({ action: 'mousemove', x: coords.x, y: coords.y });
      return;
    }

    // Mouse fizic
    const coords = getNormalizedCoordinates(e.clientX, e.clientY);
    if (!coords) return;

    activeButton = e.button === 2 ? 'right' : 'left';
    activePointerId = e.pointerId;
    isPointerDown = true;

    try {
      remoteVideo.setPointerCapture(e.pointerId);
    } catch (err) {}

    sendRemoteInput({ action: 'mousemove', x: coords.x, y: coords.y });
    sendRemoteInput({ action: 'mousedown', button: activeButton, x: coords.x, y: coords.y });
  });

  remoteVideo.addEventListener('pointermove', (e) => {
    if (!canSendRemoteInput()) return;

    if (e.pointerType === 'touch') {
      if (activeTouches.has(e.pointerId)) {
        activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      if (multiTouchActive || activeTouches.size >= 2) {
        if (activeTouches.size >= 2) {
          const pts = Array.from(activeTouches.values());
          const [p1, p2] = pts;
          const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
          const midX = (p1.x + p2.x) / 2;
          const midY = (p1.y + p2.y) / 2;

          zoomScale = Math.max(1, Math.min(5, pinchStartScale * (dist / pinchStartDist)));
          zoomPanX = pinchStartPanX + (midX - pinchStartMidX);
          zoomPanY = pinchStartPanY + (midY - pinchStartMidY);
          applyVideoTransform();
        }
        return;
      }

      if (!touchMoved && Math.hypot(e.clientX - touchStartX, e.clientY - touchStartY) > TOUCH_MOVE_THRESHOLD) {
        touchMoved = true;
        clearLongPressTimer();
      }

      if (!isPointerDown || e.pointerId !== activePointerId) return;
    }

    const now = Date.now();
    if (now - lastMoveSent < 16) return;

    const coords = getNormalizedCoordinates(e.clientX, e.clientY);
    if (!coords) return;

    lastMoveSent = now;
    sendRemoteInput({ action: 'mousemove', x: coords.x, y: coords.y });
  });

  remoteVideo.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'touch') {
      clearLongPressTimer();
      const wasLongPress = longPressTriggered;
      longPressTriggered = false;
      activeTouches.delete(e.pointerId);

      if (activeTouches.size >= 2) {
        initPinchState();
        return;
      }

      if (activeTouches.size === 0) {
        pinchStartDist = 0;
        if (multiTouchActive) {
          multiTouchActive = false;
          if (zoomScale <= 1.05) resetZoom();
          return;
        }
      }

      const elapsed = Date.now() - touchStartTime;
      const movedDist = Math.hypot(e.clientX - touchStartX, e.clientY - touchStartY);

      if (!wasLongPress && !multiTouchActive && !touchMoved && movedDist <= TOUCH_MOVE_THRESHOLD && elapsed <= TAP_MAX_MS) {
        const coords = getNormalizedCoordinates(e.clientX, e.clientY);
        sendClickAt(coords, 'left');
      }

      if (e.pointerId === activePointerId) {
        isPointerDown = false;
        activePointerId = null;
      }
      touchMoved = false;
      return;
    }

    releasePointerHold(e);
  });

  remoteVideo.addEventListener('pointercancel', (e) => {
    if (e.pointerType === 'touch') {
      clearLongPressTimer();
      longPressTriggered = false;
      touchMoved = false;
      activeTouches.delete(e.pointerId);
      if (activeTouches.size < 2) {
        pinchStartDist = 0;
      }
      if (activeTouches.size === 0) {
        multiTouchActive = false;
      }
      if (e.pointerId === activePointerId) {
        isPointerDown = false;
        activePointerId = null;
      }
      return;
    }

    releasePointerHold(e);
  });

  window.addEventListener('blur', () => {
    clearLongPressTimer();
    longPressTriggered = false;
    touchMoved = false;
    multiTouchActive = false;
    activeTouches.clear();
    pinchStartDist = 0;
    releasePointerHold({});
  });

  remoteVideo.addEventListener('wheel', (e) => {
    if (!canSendRemoteInput()) return;
    e.preventDefault();

    const now = Date.now();
    if (now - lastWheelSent < 25) return;

    const coords = getNormalizedCoordinates(e.clientX, e.clientY);
    if (!coords) return;

    const direction = e.deltaY > 0 ? 'down' : e.deltaY < 0 ? 'up' : null;
    if (!direction) return;

    lastWheelSent = now;
    sendRemoteInput({
      action: 'wheel',
      direction,
      deltaY: e.deltaY,
      x: coords.x,
      y: coords.y
    });
  }, { passive: false });
}

function syncWebrtcStateUI(pc) {
  const state = pc.connectionState || pc.iceConnectionState;

  if (state === 'connected' || state === 'completed') {
    setWebrtcStatus('ok', 'Conectat P2P');
    setSessionActiveUI(true);
  } else if (state === 'connecting' || state === 'checking' || state === 'new') {
    setWebrtcStatus('warn', 'Se conectează...');
  } else if (state === 'failed') {
    setWebrtcStatus('err', 'Eșuat (NAT/Firewall)');
    disconnectSession(false, 'Conexiunea P2P a eșuat.');
  } else if (state === 'closed' || state === 'disconnected') {
    disconnectSession(false, 'Conexiunea P2P s-a întrerupt.');
  }
}

async function startViewerCall(hostId) {
  pendingCandidates = [];
  if (peerConnection) {
    try { peerConnection.close(); } catch (e) {}
  }

  peerConnection = new RTCPeerConnection(rtcConfig);
  peerConnection.onconnectionstatechange = () => syncWebrtcStateUI(peerConnection);
  peerConnection.oniceconnectionstatechange = () => syncWebrtcStateUI(peerConnection);
  setSessionActiveUI(true);

  inputChannel = peerConnection.createDataChannel('remoteInput', { ordered: true });

  peerConnection.ontrack = (event) => {
    if (event.streams && event.streams[0]) {
      remoteVideo.srcObject = event.streams[0];
      placeholder.style.display = 'none';
      remoteVideo.style.display = 'block';
      resetZoom();
      setWebrtcStatus('ok', 'Conectat P2P');
      setSidebarHidden(true);
    }
  };

  peerConnection.onicecandidate = (e) => {
    if (e.candidate) {
      sendSignalMessage(hostId, {
        type: 'signal',
        senderId: myRawId,
        signal: { candidate: e.candidate }
      });
    }
  };

  peerConnection.addTransceiver('video', { direction: 'recvonly' });

  const offer = await peerConnection.createOffer();
  await peerConnection.setLocalDescription(offer);

  sendSignalMessage(hostId, {
    type: 'signal',
    senderId: myRawId,
    signal: offer
  });
}

btnToggleSidebar.addEventListener('click', () => {
  setSidebarHidden(!document.body.classList.contains('sidebar-hidden'));
});

btnDisconnect.addEventListener('click', () => {
  disconnectSession(true, 'Deconectat. Așteptare conexiune...');
});

btnConnect.addEventListener('click', () => {
  const targetId = elTargetId.value.replace(/\D/g, '');
  const targetPass = elTargetPass.value.trim();

  if (!targetId || !targetPass) {
    alert('Introduceți ID-ul și Parola!');
    return;
  }

  pendingAuthTargetId = targetId;
  placeholder.innerText = 'Se verifică parola...';
  setWebrtcStatus('warn', 'Verificare parolă...');

  sendSignalMessage(targetId, {
    type: 'auth-check',
    fromId: myRawId,
    password: targetPass
  });
});

myRawId = getOrCreateViewerId();
elMyId.innerText = formatId(myRawId);
connectSignalingBroker();
setupInputListeners();
