# Nox Remote Control (`nox-remote`)

Aplicație desktop de control la distanță peer-to-peer (P2P) construită cu **Electron**, **WebRTC** și **MQTT**, fără dependență de servere de tunelare proprii.

## Arhitectură
* **Semnalizare:** broker MQTT (`wss://broker.emqx.io:8084/mqtt`) pentru autentificare (`auth-check` / `auth-response`), schimb de oferte/răspunsuri SDP și candidați ICE.
* **Transport P2P:** `RTCPeerConnection` pentru fluxul video de ecran și `RTCDataChannel` dedicate pentru control (`remoteInput`) și transfer de fișiere (`fileTransfer`), cu traversare NAT prin servere STUN.
* **Control nativ fără `robotjs`:** worker persistent (`nox_mouse.exe` pe Windows) și `xdotool` pe Linux pentru mișcare cursor, click, scroll (`wheel`) și taste.

## Funcționalități
* ID persistent per dispozitiv și parolă generată la fiecare pornire.
* Indicatori de stare în timp real în panoul lateral pentru **Semnalizare MQTT** și **Tunel P2P WebRTC**.
* Control mouse (mișcare, butoane, scroll) și tastatură, cu ignorarea coordonatelor când fereastra este minimalizată (`document.hidden`)..
* Transfer de fișiere prin drag-and-drop direct peste `RTCDataChannel`, cu salvare pe Desktop.
* Panou lateral pliabil și buton de deconectare pe durata sesiunii.

## Structura proiectului

```
nox-remote/
├── build/
│   ├── icon.ico
│   └── icon.png
├── index.html
├── main.js
├── package.json
├── package-lock.json
├── README.md
└── renderer.js
```

* **`main.js`:** procesul principal Electron (gestionare fereastră, integrare sistem și control nativ).
* **`index.html` și `renderer.js`:** interfața aplicației, semnalizarea MQTT, negocierea WebRTC (`RTCPeerConnection` / `RTCDataChannel`) și logica de transfer fișiere.
* **`build/`:** iconițele aplicației (`icon.ico` pentru Windows și `icon.png` pentru Linux)[cite: 5].
* **`package.json` și `package-lock.json`:** dependențele și scripturile npm pentru rulare și împachetare[cite: 5, 6].

*(Opțional)* Dacă folosești și clientul Android (`nox-remote-android`), acesta include `capacitor.config.json`, `package.json`, `assets/icon.png` și interfața web din `www/` (`index.html`, `mqtt.min.js`, `viewer.js`)[cite: 4].

## Cerințe pe Linux (sesiune X11)
Pe Linux (X11), asigură-te că `xdotool` este instalat pentru simularea evenimentelor de mouse și tastatură:

```bash
sudo apt install -y xdotool
```

## Instalare și rulare în dezvoltare
```bash
npm install
npm start



```
## Împachetare


# Pachet Debian (.deb)
```bash
npm run dist:deb

```
# Pachet RPM (.rpm)
```bash
npm run dist:rpm

```
# Installer Windows (NSIS)
```bash
npm run dist:win

```


========================================================================

# Nox Remote Android

**Nox Remote Android** este o soluție ușoară de control la distanță (Remote Desktop) bazată pe **WebRTC (P2P)** și semnalizare **MQTT**, compusă din două componente:
1. **Nox Remote Desktop (Host & Viewer)** — aplicație Electron pentru Linux și Windows.
2. **Nox Remote Viewer (Android)** — aplicație mobilă construită cu Capacitor pentru vizualizare și control tactil complet (click, drag & drop, scroll).

---

## Caracteristici principale

* **Conexiune directă P2P (WebRTC):** Flux video cu latență redusă și canal de date securizat (`DataChannel`) pentru comenzi de input.
* **Semnalizare prin MQTT:** Autentificare rapidă pe bază de **ID unic (9 cifre)** și **parolă dinamică (4 cifre)** generată la fiecare pornire a gazdei.
* **Control complet de pe Android:** Suport nativ pentru atingere, click stânga/dreapta și tragere (drag & drop) direct pe ecranul telefonului.
* **Multi-platformă pe Desktop:** Suport nativ pentru executarea comenzilor de mouse și tastatură pe Linux (`xdotool` / `robotjs`) și Windows (worker nativ `user32.dll` / `robotjs`).

---

## Structura proiectului

```text
nox-remote-android/          # Clientul Android (Capacitor)
    │ 
    ├── www/
    │   ├── index.html       # Interfața web adaptată pentru mobil
    │   ├── viewer.js        # Logica WebRTC, MQTT și evenimente touch/pointer
    │   └── mqtt.min.js      # Client MQTT peste WebSockets
    ├── assets/
    │   └── icon.png         # Iconița aplicației
    ├── capacitor.config.json
    └── package.json
```

---

## Instalare rapidă (Binare pre-compilate)

Dacă nu dorești să compilezi aplicațiile din codul sursă, poți descărca pachetele gata pregătite din secțiunea **[Releases](../../releases)**:
* **Android:** Descarcă `Nox-Remote-Viewer.apk` și instalează-l pe telefon (activează *Install from unknown sources* dacă este necesar).

---

## Compilare din codul sursă

### Aplicația Android (Capacitor)

#### Cerințe
* **Node.js** (v18+)
* **JDK 21** (`openjdk-21-jdk`)
* **Android SDK** configurat (`ANDROID_HOME` setat în mediu)

#### Pași de compilare (APK Debug)
Proiectul nu include folderul generat `android/` în repository; acesta se creează automat din sursele web:

```bash
cd nox-remote-android

# 1. Instalare dependențe
npm install @capacitor/core @capacitor/cli @capacitor/android

# 2. Inițializare configurație Capacitor (înlocuiește "application ID" cu un ID valid, ex: com.nox.remote.viewer)
npx cap init "Nox Remote Viewer" "application ID" --web-dir=www

# 3. Inițializare proiect nativ Android, Generare iconițe Android din ./assets/icon.png și Copiere fișiere web
npx cap add android
npx @capacitor/assets generate --android
npx cap copy android

# 4. Compilare APK
cd android
JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64 ./gradlew assembleDebug
```

APK-ul rezultat va fi generat în:
`android/app/build/outputs/apk/debug/app-debug.apk`

---

## Utilizare

1. **Pornește Nox Remote pe PC (Host):** Notează **ID-ul** (9 cifre) și **Parola** afișate în interfață.
2. **Deschide Nox Remote pe telefon (sau pe alt PC):**
   * Verifică statusul *Semnalizare MQTT: Online*.
   * Introdu **ID-ul Partener** și **Parola Partener**.
   * Apasă **Conectare**.
3. **Control de pe telefon:**
   * **Atingere scurtă:** Click stânga.
   * **Atingere și glisare:** Mutare cursor și tragere (drag & drop).
   * **Butonul `☰ Panou`:** Ascunde sau afișează bara laterală de conectare.

---

## Securitate și confidențialitate

* Parolele de sesiune sunt generate aleatoriu la fiecare pornire a aplicației host.
* Fluxul video și comenzile de control circulă direct între dispozitive prin **WebRTC criptat (DTLS/SRTP)**.
* Cheile de semnare (`.jks` / `.keystore`) și artefactele de build sunt excluse prin `.gitignore` și nu sunt stocate în repository.ptat (DTLS/SRTP)**.
* Cheile de semnare (`.jks` / `.keystore`) și artefactele de build sunt excluse prin `.gitignore` și nu sunt stocate în repository.
