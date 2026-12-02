const { ipcRenderer } = require('electron');
const mqtt = require('mqtt');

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
let brokerIndex = 0;
let peerConnection = null;
let fileChannel = null;
let inputChannel = null;
let localScreenStream = null;
let myCredentials = {};
let targetHostId = null;
let pendingAuthTargetId = null;
let pendingCandidates = [];
let lastMoveSent = 0;
let lastWheelSent = 0;

let receivedBuffers = [];
let fileMetadata = null;

const elMyId = document.getElementById('my-id');
const elMyPass = document.getElementById('my-pass');
const elTargetId = document.getElementById('target-id');
const elTargetPass = document.getElementById('target-pass');
const btnConnect = document.getElementById('btn-connect');
const btnDisconnect = document.getElementById('btn-disconnect');
const btnToggleSidebar = document.getElementById('btn-toggle-sidebar');
const remoteVideo = document.getElementById('remote-video');
const placeholder = document.getElementById('placeholder');
const elMqttStatus = document.getElementById('mqtt-status');
const elWebrtcStatus = document.getElementById('webrtc-status');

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
      senderId: myCredentials.rawId
    });
  }

  if (fileChannel) {
    try { fileChannel.close(); } catch (e) {}
    fileChannel = null;
  }

  if (inputChannel) {
    try { inputChannel.close(); } catch (e) {}
    inputChannel = null;
  }

  if (localScreenStream) {
    try {
      localScreenStream.getTracks().forEach((track) => track.stop());
    } catch (e) {}
    localScreenStream = null;
  }

  if (peerConnection) {
    try {
      peerConnection.onconnectionstatechange = null;
      peerConnection.oniceconnectionstatechange = null;
      peerConnection.onicecandidate = null;
      peerConnection.ontrack = null;
      peerConnection.ondatachannel = null;
      peerConnection.close();
    } catch (e) {}
    peerConnection = null;
  }

  targetHostId = null;
  pendingAuthTargetId = null;
  pendingCandidates = [];
  receivedBuffers = [];
  fileMetadata = null;
  lastMoveSent = 0;
  lastWheelSent = 0;

  remoteVideo.srcObject = null;
  remoteVideo.style.display = 'none';
  placeholder.style.display = 'block';
  placeholder.innerText = statusMessage;

  setWebrtcStatus('idle', 'Inactiv');
  setSessionActiveUI(false);
  setSidebarHidden(false);
}

async function init() {
  myCredentials = await ipcRenderer.invoke('get-credentials');
  elMyId.innerText = myCredentials.formattedId;
  elMyPass.innerText = myCredentials.password;

  btnToggleSidebar.addEventListener('click', () => {
    setSidebarHidden(!document.body.classList.contains('sidebar-hidden'));
  });

  btnDisconnect.addEventListener('click', () => {
    disconnectSession(true, 'Deconectat. Așteptare conexiune...');
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      lastMoveSent = 0;
      lastWheelSent = 0;
    }
  });

  connectSignalingBroker();
  setupInputListeners();
  setupFileDropListener();
}

function connectSignalingBroker() {
  if (mqttClient) {
    try {
      mqttClient.end(true);
    } catch (e) {}
  }

  const brokerUrl = MQTT_BROKERS[brokerIndex % MQTT_BROKERS.length];
  const brokerLabel = brokerUrl.includes('emqx') ? 'EMQX' : 'Mosquitto';
  brokerIndex += 1;

  setMqttStatus('warn', `Conectare (${brokerLabel})...`);

  const clientId = `nox_${myCredentials.rawId}_${Math.random().toString(16).slice(2, 8)}`;
  mqttClient = mqtt.connect(brokerUrl, {
    clientId,
    clean: true,
    reconnectPeriod: 3000,
    connectTimeout: 8000
  });

  mqttClient.on('connect', () => {
    const myTopic = `${TOPIC_PREFIX}${myCredentials.rawId}`;
    mqttClient.subscribe(myTopic, { qos: 0 }, (err) => {
      if (!err) {
        setMqttStatus('ok', `Online (${brokerLabel})`);
      } else {
        setMqttStatus('err', 'Eroare abonare');
      }
    });
  });

  mqttClient.on('reconnect', () => {
    setMqttStatus('warn', `Reconectare (${brokerLabel})...`);
  });

  mqttClient.on('close', () => {
    setMqttStatus('err', 'Deconectat');
  });

  mqttClient.on('error', () => {
    setMqttStatus('err', 'Eroare broker');
  });

  mqttClient.on('message', async (_topic, messageBuffer) => {
    let data;
    try {
      data = JSON.parse(messageBuffer.toString('utf8'));
    } catch (e) {
      return;
    }

    if (data.type === 'disconnect') {
      if (data.senderId && data.senderId === targetHostId) {
        disconnectSession(false, 'Partenerul a închis conexiunea.');
      }
      return;
    }

    if (data.type === 'auth-check') {
      const isValid = String(data.password) === String(myCredentials.password);
      sendSignalMessage(data.fromId, {
        type: 'auth-response',
        success: isValid,
        targetId: myCredentials.rawId,
        error: isValid ? undefined : 'Parolă incorectă'
      });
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
      const senderId = data.senderId;

      if (data.signal.type === 'offer') {
        disconnectSession(false, 'Cerere primită. Se inițiază captura...');
        targetHostId = senderId;
        setSessionActiveUI(true);
        setWebrtcStatus('warn', 'Se pregătește ecranul...');
        await setupHostWebRTC(senderId);

        await peerConnection.setRemoteDescription(new RTCSessionDescription(data.signal));
        await processPendingCandidates();

        const answer = await peerConnection.createAnswer();
        await peerConnection.setLocalDescription(answer);

        sendSignalMessage(senderId, {
          type: 'signal',
          senderId: myCredentials.rawId,
          signal: answer
        });
      } else if (data.signal.type === 'answer') {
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

function setupInputChannelEvents(channel) {
  channel.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === 'remote-input' && msg.input) {
        ipcRenderer.send('execute-input', msg.input);
      }
    } catch (e) {}
  };
}

function sendRemoteInput(input) {
  if (!canSendRemoteInput()) return;
  if (!inputChannel || inputChannel.readyState !== 'open') return;
  inputChannel.send(JSON.stringify({
    type: 'remote-input',
    input
  }));
}

function setupFileChannelEvents(channel) {
  channel.binaryType = 'arraybuffer';

  channel.onmessage = async (event) => {
    if (typeof event.data === 'string') {
      const msg = JSON.parse(event.data);
      if (msg.type === 'file-start') {
        fileMetadata = msg;
        receivedBuffers = [];
      } else if (msg.type === 'file-end') {
        const arrayBuffer = await new Blob(receivedBuffers).arrayBuffer();
        await ipcRenderer.invoke('save-received-file', {
          name: fileMetadata.name,
          buffer: Array.from(new Uint8Array(arrayBuffer))
        });
        alert(`Fișierul "${fileMetadata.name}" a fost primit și salvat pe Desktop!`);
        receivedBuffers = [];
        fileMetadata = null;
      }
    } else {
      receivedBuffers.push(event.data);
    }
  };
}

function setupFileDropListener() {
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    if (!fileChannel || fileChannel.readyState !== 'open') {
      alert('Conexiunea P2P nu este activă sau pregătită pentru transfer!');
      return;
    }

    const files = e.dataTransfer.files;
    if (files.length > 0) {
      await sendFileInChunks(files[0]);
    }
  });
}

async function sendFileInChunks(file) {
  fileChannel.send(JSON.stringify({
    type: 'file-start',
    name: file.name,
    size: file.size
  }));

  const chunkSize = 16384;
  const arrayBuffer = await file.arrayBuffer();

  for (let offset = 0; offset < arrayBuffer.byteLength; offset += chunkSize) {
    const chunk = arrayBuffer.slice(offset, offset + chunkSize);
    fileChannel.send(chunk);

    while (fileChannel.bufferedAmount > 65536) {
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  fileChannel.send(JSON.stringify({ type: 'file-end' }));
  alert(`Fișierul "${file.name}" a fost trimis cu succes!`);
}

function getNormalizedCoordinates(e) {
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

  const clickX = e.clientX - rect.left - offsetX;
  const clickY = e.clientY - rect.top - offsetY;

  const x = Math.max(0, Math.min(1, clickX / actualWidth));
  const y = Math.max(0, Math.min(1, clickY / actualHeight));

  return { x, y };
}

function setupInputListeners() {
  remoteVideo.addEventListener('mousemove', (e) => {
    if (!canSendRemoteInput()) return;

    const now = Date.now();
    if (now - lastMoveSent < 16) return;

    const coords = getNormalizedCoordinates(e);
    if (!coords) return;

    lastMoveSent = now;
    sendRemoteInput({ action: 'mousemove', x: coords.x, y: coords.y });
  });

  remoteVideo.addEventListener('mousedown', (e) => {
    if (!canSendRemoteInput()) return;

    const coords = getNormalizedCoordinates(e);
    if (!coords) return;

    sendRemoteInput({
      action: 'mousedown',
      button: e.button === 2 ? 'right' : 'left',
      x: coords.x,
      y: coords.y
    });
  });

  remoteVideo.addEventListener('mouseup', (e) => {
    if (!canSendRemoteInput()) return;

    const coords = getNormalizedCoordinates(e);
    if (!coords) return;

    sendRemoteInput({
      action: 'mouseup',
      button: e.button === 2 ? 'right' : 'left',
      x: coords.x,
      y: coords.y
    });
  });

  remoteVideo.addEventListener('wheel', (e) => {
    if (!canSendRemoteInput()) return;
    e.preventDefault();

    const now = Date.now();
    if (now - lastWheelSent < 25) return;

    const coords = getNormalizedCoordinates(e);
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

  window.addEventListener('keydown', (e) => {
    if (!canSendRemoteInput()) return;
    sendRemoteInput({ action: 'keydown', key: e.key });
  });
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

function attachConnectionListeners(pc) {
  pc.onconnectionstatechange = () => syncWebrtcStateUI(pc);
  pc.oniceconnectionstatechange = () => syncWebrtcStateUI(pc);
}

async function startViewerCall(hostId) {
  pendingCandidates = [];
  if (peerConnection) {
    try {
      peerConnection.close();
    } catch (e) {}
  }

  peerConnection = new RTCPeerConnection(rtcConfig);
  attachConnectionListeners(peerConnection);
  setSessionActiveUI(true);

  fileChannel = peerConnection.createDataChannel('fileTransfer');
  setupFileChannelEvents(fileChannel);

  inputChannel = peerConnection.createDataChannel('remoteInput', { ordered: true });
  setupInputChannelEvents(inputChannel);

  peerConnection.ontrack = (event) => {
    if (event.streams && event.streams[0]) {
      remoteVideo.srcObject = event.streams[0];
      placeholder.style.display = 'none';
      remoteVideo.style.display = 'block';
      setWebrtcStatus('ok', 'Conectat P2P');
      setSidebarHidden(true);
    }
  };

  peerConnection.onicecandidate = (e) => {
    if (e.candidate) {
      sendSignalMessage(hostId, {
        type: 'signal',
        senderId: myCredentials.rawId,
        signal: { candidate: e.candidate }
      });
    }
  };

  peerConnection.addTransceiver('video', { direction: 'recvonly' });

  const offer = await peerConnection.createOffer();
  await peerConnection.setLocalDescription(offer);

  sendSignalMessage(hostId, {
    type: 'signal',
    senderId: myCredentials.rawId,
    signal: offer
  });
}

async function setupHostWebRTC(viewerId) {
  pendingCandidates = [];
  peerConnection = new RTCPeerConnection(rtcConfig);
  attachConnectionListeners(peerConnection);

  peerConnection.ondatachannel = (event) => {
    if (event.channel.label === 'fileTransfer') {
      fileChannel = event.channel;
      setupFileChannelEvents(fileChannel);
    } else if (event.channel.label === 'remoteInput') {
      inputChannel = event.channel;
      setupInputChannelEvents(inputChannel);
    }
  };

  peerConnection.onicecandidate = (e) => {
    if (e.candidate) {
      sendSignalMessage(viewerId, {
        type: 'signal',
        senderId: myCredentials.rawId,
        signal: { candidate: e.candidate }
      });
    }
  };

  try {
    const sources = await ipcRenderer.invoke('get-screen-sources');
    const constraints = {
      audio: false,
      video: { mandatory: { chromeMediaSource: 'desktop' } }
    };

    if (sources && sources.length > 0) {
      constraints.video.mandatory.chromeMediaSourceId = sources[0].id;
    }

    localScreenStream = await navigator.mediaDevices.getUserMedia(constraints);
    localScreenStream.getTracks().forEach((track) => peerConnection.addTrack(track, localScreenStream));
  } catch (err) {
    console.error('[HOST] Eroare captură:', err);
    setWebrtcStatus('err', 'Eroare captură ecran');
  }
}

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
    fromId: myCredentials.rawId,
    password: targetPass
  });
});

init();
