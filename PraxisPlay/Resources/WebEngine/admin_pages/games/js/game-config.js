// API_BASE and WS_BASE are defined in api-config.js

// Get session data
const urlParams = new URLSearchParams(window.location.search);
let roomCode = (urlParams.get('room') || urlParams.get('code') || '').trim().toUpperCase();

// 🚧 DEV MODE: Use mock room code if in dev mode
if (window.DEV_MODE && !roomCode) {
    console.log('🚧 DEV MODE: Using mock room code');
    roomCode = 'DEV1';
}

// Durable per-room session persistence (localStorage + sessionStorage) so mobile
// Safari/Chrome tab eviction or refresh never drops the student back to join.
const PRAXIS_ROOM_SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours

function _roomSessionStorageKey(code) {
    return `praxisPlaySession:${String(code || '').trim().toUpperCase()}`;
}

function savePersistedRoomSession(code, bundle) {
    const cleanCode = String(code || '').trim().toUpperCase();
    if (!cleanCode || !bundle || !bundle.playerSession || !bundle.playerSession.id) return;
    try {
        localStorage.setItem(_roomSessionStorageKey(cleanCode), JSON.stringify({
            roomCode: cleanCode,
            gameSession: bundle.gameSession || {},
            playerSession: bundle.playerSession,
            isGuest: Boolean(bundle.isGuest),
            waitingToEnter: Boolean(bundle.waitingToEnter),
            savedAt: Date.now()
        }));
    } catch (_) {
        // Private browsing / quota errors are non-fatal; sessionStorage still works.
    }
}

function loadPersistedRoomSession(code) {
    const cleanCode = String(code || '').trim().toUpperCase();
    if (!cleanCode) return null;
    try {
        const raw = localStorage.getItem(_roomSessionStorageKey(cleanCode));
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !parsed.playerSession || !parsed.playerSession.id) return null;
        if (parsed.savedAt && (Date.now() - parsed.savedAt) > PRAXIS_ROOM_SESSION_TTL_MS) {
            localStorage.removeItem(_roomSessionStorageKey(cleanCode));
            return null;
        }
        return parsed;
    } catch (_) {
        return null;
    }
}

// Session state variables (mutable so inline join card can populate them without reloading)
let gameSession = JSON.parse(sessionStorage.getItem('gameSession') || '{}');
let playerSession = JSON.parse(sessionStorage.getItem('playerSession') || '{}');
let isGuest = sessionStorage.getItem('isGuest') === 'true';
let isWaitingToEnter = sessionStorage.getItem('waitingToEnter') === 'true';

// Hydrate from durable localStorage if sessionStorage was wiped (e.g. iOS Safari tab reload)
if (roomCode && (!playerSession || !playerSession.id) && !(typeof window !== 'undefined' && window.isProjectorMode)) {
    const restored = loadPersistedRoomSession(roomCode);
    if (restored) {
        gameSession = restored.gameSession || {};
        playerSession = restored.playerSession || {};
        isGuest = Boolean(restored.isGuest);
        isWaitingToEnter = Boolean(restored.waitingToEnter);
        try {
            sessionStorage.setItem('gameSession', JSON.stringify(gameSession));
            sessionStorage.setItem('playerSession', JSON.stringify(playerSession));
            sessionStorage.setItem('isGuest', String(isGuest));
            sessionStorage.setItem('waitingToEnter', String(isWaitingToEnter));
        } catch (_) {}
    }
}

// Expose on window for easy coordination
if (typeof window !== 'undefined') {
    window.roomCode = roomCode;
    window.gameSession = gameSession;
    window.playerSession = playerSession;
    window.isGuest = isGuest;
    window.isWaitingToEnter = isWaitingToEnter;
    window.savePersistedRoomSession = savePersistedRoomSession;
    window.loadPersistedRoomSession = loadPersistedRoomSession;
}

// Canonical HTTP snapshot state tracking (replaces fragile event-only assumptions)
let lastKnownStateVersion = -1;
let lastKnownPhase = null;
let hasRenderedLiveView = false;
let lastRenderedResultsKey = null;
let hasRenderedFinalStandings = false;
let statePollTimer = null;
let stateSyncInFlight = false;

// Store the latest leaderboard globally so we can use it in final standings
let latestLeaderboard = [];
let leaderboardVisibility = 'always_show'; // Default

// WebSocket connection
let websocket = null;
let gameType = null;
let gameStartTime = null;
// Identity of the round currently in play, echoed back on every action so the
// server can tell a live message from one left over by a finished round.
let currentRoundInstanceId = null;

// Reconnection. `sessionEndedDeliberately` separates "the game is over" and
// "you were removed" from an ordinary dropped socket, so a kicked player is
// never auto-rejoined and a finished session stops retrying.
let sessionEndedDeliberately = false;
let reconnectAttempts = 0;
let reconnectTimer = null;
const MAX_RECONNECT_ATTEMPTS = 8;
let nextGameType = null; // Store the upcoming game type for showing instructions
let timerInterval = null;
let numberlineMin = 0;
let numberlineMax = 100;
let submittedGuesses = []; // Track all submitted guesses for dynamic range
let initialNumberlineMin = 0; // Store initial config values
let initialNumberlineMax = 100;

let connectionAttemptStart = Date.now();
let progressMessageInterval = null;
