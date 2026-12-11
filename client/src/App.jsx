import { useEffect, useRef, useState } from 'react'
import { io } from 'socket.io-client'
import DrawingCanvas from './components/DrawingCanvas.jsx'

const AVATARS = ['🐸', '🦊', '🐻', '🐼', '🐙', '🦄', '🐝', '🐧']

function getInviteCode() {
  if (typeof window === 'undefined') return ''
  const code = new URLSearchParams(window.location.search).get('room')
  return code && /^[A-Z]{4}$/i.test(code) ? code.toUpperCase() : ''
}

function request(socket, event, payload = {}) {
  return new Promise((resolve, reject) => {
    if (!socket?.connected) {
      reject(new Error('No hay conexión con el servidor.'))
      return
    }

    socket.timeout(7000).emit(event, payload, (timeoutError, response) => {
      if (timeoutError) {
        reject(new Error('El servidor no respondió. Inténtalo otra vez.'))
      } else if (!response?.ok) {
        reject(new Error(response?.error || 'No se pudo completar la solicitud.'))
      } else {
        resolve(response)
      }
    })
  })
}

function Brand({ compact = false }) {
  return (
    <div className="flex items-center gap-3">
      <div className="brand-mark" aria-hidden="true">
        <span>✎</span>
      </div>
      <div className="leading-tight">
        <p className="font-black tracking-tight text-ink">Teléfono Roto</p>
        {!compact && <p className="text-xs font-semibold tracking-[.16em] text-slate-400">ILUSTRADO</p>}
      </div>
    </div>
  )
}

function ConnectionBadge({ connected }) {
  return (
    <div className={`connection-badge ${connected ? 'is-online' : 'is-offline'}`}>
      <span className="h-2 w-2 rounded-full bg-current" />
      {connected ? 'Conectado' : 'Conectando…'}
    </div>
  )
}

function AvatarPicker({ value, onChange }) {
  return (
    <div className="grid grid-cols-8 gap-2">
      {AVATARS.map((avatar) => (
        <button
          key={avatar}
          type="button"
          onClick={() => onChange(avatar)}
          aria-label={`Elegir avatar ${avatar}`}
          aria-pressed={value === avatar}
          className={`avatar-option ${value === avatar ? 'avatar-selected' : ''}`}
        >
          {avatar}
        </button>
      ))}
    </div>
  )
}

function PlayerAvatar({ avatar, large = false }) {
  return (
    <div className={`player-avatar ${large ? 'player-avatar-large' : ''}`} aria-hidden="true">
      {avatar || '🙂'}
    </div>
  )
}

function DrawingPrompt({ entry }) {
  if (!entry) return <p className="text-sm font-semibold text-slate-400">Paso sin contenido disponible.</p>
  if (entry.type === 'drawing') {
    if (!entry.content || (typeof entry.content !== 'object')) {
      return <p className="text-sm font-semibold text-slate-400">Dibujo no disponible.</p>
    }
    return (
      <div className="prompt-art">
        <DrawingCanvas key={entry.createdAt} initialDrawing={entry.content} readOnly />
      </div>
    )
  }
  if (entry.type === 'skipped') {
    return <p className="text-sm font-semibold text-slate-400">La pista anterior quedó en blanco. Puedes continuar igualmente.</p>
  }
  if (typeof entry.content !== 'string' || !entry.content.trim()) {
    return <p className="text-sm font-semibold text-slate-400">Frase no disponible.</p>
  }
  return <p className="prompt-phrase">“{entry.content}”</p>
}

function App() {
  const socketRef = useRef(null)
  const [connected, setConnected] = useState(false)
  const [screen, setScreen] = useState('home')
  const [room, setRoom] = useState(null)
  const [playerId, setPlayerId] = useState(null)
  const [name, setName] = useState('')
  const [avatar, setAvatar] = useState(AVATARS[0])
  const [joinCode, setJoinCode] = useState(getInviteCode)
  const [roomMode, setRoomMode] = useState(() => getInviteCode() ? 'join' : 'create')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [phrase, setPhrase] = useState('')
  const [phraseSent, setPhraseSent] = useState(false)
  const [phraseProgress, setPhraseProgress] = useState({ submitted: 0, total: 0 })
  const [turn, setTurn] = useState(null)
  const [roundInfo, setRoundInfo] = useState(null)
  const [secondsLeft, setSecondsLeft] = useState(0)
  const [guess, setGuess] = useState('')
  const [drawing, setDrawing] = useState({ strokes: [] })
  const [turnSubmitted, setTurnSubmitted] = useState(false)
  const [chains, setChains] = useState([])
  const [copied, setCopied] = useState(false)
  const drawingRef = useRef(null)

  useEffect(() => {
    const socket = io()
    socketRef.current = socket

    socket.on('connect', () => {
      setConnected(true)
      setError('')
    })
    socket.on('disconnect', () => setConnected(false))
    socket.on('connect_error', () => {
      setConnected(false)
      setError('No se pudo conectar al servidor. Comprueba que esté activo en el puerto 3001.')
    })
    socket.on('server:error', ({ message }) => setError(message))
    socket.on('room:update', (nextRoom) => {
      setRoom(nextRoom)
      if (nextRoom.phase === 'lobby') setScreen('lobby')
      if (nextRoom.phase === 'phrases') setScreen('phrase')
      if (nextRoom.phase === 'playing') setScreen('game')
      if (nextRoom.phase === 'results') setScreen('results')
    })
    socket.on('game:phrases', ({ players }) => {
      setPhrase('')
      setPhraseSent(false)
      setPhraseProgress({ submitted: 0, total: players.length })
      setScreen('phrase')
    })
    socket.on('game:phrase-progress', setPhraseProgress)
    socket.on('game:turn', (nextTurn) => {
      setTurn(nextTurn)
      setGuess('')
      setDrawing({ strokes: [] })
      setTurnSubmitted(false)
      setScreen('game')
    })
    socket.on('game:round', (nextRound) => {
      setRoundInfo({ ...nextRound, deadline: Date.now() + nextRound.durationMs })
    })
    socket.on('game:results', ({ chains: finalChains }) => {
      setChains(finalChains)
      setScreen('results')
    })

    return () => {
      socket.removeAllListeners()
      socket.disconnect()
      socketRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!roundInfo?.deadline) return undefined

    const updateTime = () => {
      setSecondsLeft(Math.max(0, Math.ceil((roundInfo.deadline - Date.now()) / 1000)))
    }
    updateTime()
    const intervalId = window.setInterval(updateTime, 200)
    return () => window.clearInterval(intervalId)
  }, [roundInfo?.deadline])

  async function enterRoom(event) {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      const eventName = roomMode === 'create' ? 'room:create' : 'room:join'
      const payload = { name: name.trim(), avatar }
      if (roomMode === 'join') payload.code = joinCode.trim().toUpperCase()
      const response = await request(socketRef.current, eventName, payload)
      setPlayerId(response.playerId)
      setRoom(response.room)
      setScreen('lobby')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  async function toggleReady() {
    if (!room || !playerId) return
    const player = room.players.find((participant) => participant.id === playerId)
    setError('')
    try {
      await request(socketRef.current, 'player:ready', { ready: !player?.ready })
    } catch (requestError) {
      setError(requestError.message)
    }
  }

  async function startGame() {
    setError('')
    try {
      await request(socketRef.current, 'game:start')
    } catch (requestError) {
      setError(requestError.message)
    }
  }

  async function submitPhrase(event) {
    event.preventDefault()
    if (!phrase.trim()) return
    setError('')
    setBusy(true)
    try {
      await request(socketRef.current, 'game:phrase', { text: phrase.trim() })
      setPhraseSent(true)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  async function submitTurn(event) {
    event.preventDefault()
    if (!turn || !roundInfo || turnSubmitted || secondsLeft === 0) return
    const payload = { round: turn.round }
    if (turn.kind === 'draw') {
      if (!drawing.strokes?.length) {
        setError('Añade al menos un trazo antes de entregar.')
        return
      }
      payload.drawing = drawingRef.current?.exportDrawing?.() || drawing
    } else {
      if (!guess.trim()) return
      payload.text = guess.trim()
    }

    setBusy(true)
    setError('')
    try {
      await request(socketRef.current, 'game:submit', payload)
      setTurnSubmitted(true)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  async function shareRoomInvite() {
    const inviteUrl = new URL(window.location.href)
    inviteUrl.searchParams.set('room', room.code)
    const shareData = {
      title: 'Teléfono Roto Ilustrado',
      text: `Únete a mi sala con el código ${room.code}`,
      url: inviteUrl.toString(),
    }

    try {
      if (navigator.share) {
        await navigator.share(shareData)
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1800)
        return
      }
    } catch (shareError) {
      if (shareError.name === 'AbortError') return
    }

    try {
      await navigator.clipboard.writeText(inviteUrl.toString())
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      setError(`No se pudo compartir el enlace. Comparte manualmente el código ${room.code}.`)
    }
  }

  function returnHome() {
    socketRef.current?.disconnect()
    socketRef.current?.connect()
    setScreen('home')
    setRoom(null)
    setPlayerId(null)
    setChains([])
    setError('')
    setPhrase('')
    setPhraseSent(false)
    setTurn(null)
    setRoundInfo(null)
  }

  const me = room?.players.find((player) => player.id === playerId)
  const isHost = room?.hostId === playerId
  const everyoneReady = room?.players.length >= 2 && room.players.every((player) => player.ready)
  const safeChains = Array.isArray(chains)
    ? chains.filter((chain) => chain && typeof chain === 'object')
    : []
  const progress = roundInfo ? (secondsLeft / (roundInfo.durationMs / 1000)) * 100 : 0

  return (
    <div className="app-shell min-h-screen bg-paper text-ink">
      <div className="ambient ambient-one" />
      <div className="ambient ambient-two" />
      <header className="relative z-10 mx-auto flex w-full max-w-7xl items-center justify-between px-5 py-5 sm:px-8 lg:px-12">
        <Brand />
        <ConnectionBadge connected={connected} />
      </header>

      <main className="relative z-10 mx-auto w-full max-w-7xl px-5 pb-12 sm:px-8 lg:px-12">
        {error && (
          <div className="error-banner" role="alert">
            <span>¡Ups!</span>
            {error}
            <button type="button" aria-label="Cerrar aviso" onClick={() => setError('')}>×</button>
          </div>
        )}

        {screen === 'home' && (
          <section className="home-layout">
            <div className="home-intro">
              <div className="eyebrow"><span className="eyebrow-dot" /> UN JUEGO DE DIBUJAR Y ADIVINAR</div>
              <h1>Las ideas viajan.<br /><span>Y se transforman.</span></h1>
              <p className="intro-copy">
                Una frase, un dibujo, una nueva interpretación. Reúne a tu gente y descubre hasta dónde llega el teléfono roto.
              </p>
              <div className="doodle-scene" aria-label="Ilustración decorativa: frase, dibujo y adivinanza">
                <div className="doodle-note note-phrase"><span>“Un gato astronauta”</span><i>✦</i></div>
                <div className="doodle-arrow arrow-one">↘</div>
                <div className="doodle-note note-drawing"><span className="doodle-cat">🐱</span><span className="doodle-planet">◉</span></div>
                <div className="doodle-arrow arrow-two">↙</div>
                <div className="doodle-note note-guess"><span>¿Un ovni peludo?</span><i>?</i></div>
                <div className="sparkle sparkle-a">✳</div>
                <div className="sparkle sparkle-b">✦</div>
              </div>
              <div className="feature-pills">
                <span>🎨 Dibuja</span><span>💭 Adivina</span><span>🎉 Revela</span>
              </div>
            </div>

            <form className="entry-card" onSubmit={enterRoom}>
              <div className="entry-card-heading">
                <div>
                  <p className="card-kicker">PREPARA TU PERSONAJE</p>
                  <h2>¿Quién eres hoy?</h2>
                </div>
                <span className="entry-sticker" aria-hidden="true">✷</span>
              </div>

              <label className="field-label" htmlFor="player-name">Tu nombre</label>
              <input
                id="player-name"
                className="text-field"
                value={name}
                onChange={(event) => setName(event.target.value.slice(0, 24))}
                placeholder="Ej. Frida"
                maxLength={24}
                autoComplete="nickname"
                required
              />

              <span className="field-label avatar-label">Elige tu avatar</span>
              <AvatarPicker value={avatar} onChange={setAvatar} />

              <div className="mode-tabs" role="tablist" aria-label="Acción de sala">
                <button type="button" role="tab" aria-selected={roomMode === 'create'} className={roomMode === 'create' ? 'mode-tab active' : 'mode-tab'} onClick={() => setRoomMode('create')}>
                  Crear sala
                </button>
                <button type="button" role="tab" aria-selected={roomMode === 'join'} className={roomMode === 'join' ? 'mode-tab active' : 'mode-tab'} onClick={() => setRoomMode('join')}>
                  Unirme
                </button>
              </div>

              {roomMode === 'join' && (
                <label className="field-label code-field-label" htmlFor="room-code">
                  Código de sala
                  <input
                    id="room-code"
                    className="text-field room-code-input"
                    value={joinCode}
                    onChange={(event) => setJoinCode(event.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4))}
                    placeholder="ABCD"
                    maxLength={4}
                    autoComplete="off"
                    required
                  />
                </label>
              )}

              <button className="primary-button entry-submit" type="submit" disabled={!connected || busy || !name.trim() || (roomMode === 'join' && joinCode.length !== 4)}>
                {busy ? 'Un momento…' : roomMode === 'create' ? 'Crear una sala' : 'Entrar a la sala'}
                <span aria-hidden="true">↗</span>
              </button>
              <p className="form-footnote">Gratis, sin cuentas. Solo necesitas imaginación.</p>
            </form>
          </section>
        )}

        {screen === 'lobby' && room && (
          <section className="lobby-layout">
            <div className="lobby-heading">
              <p className="eyebrow"><span className="eyebrow-dot" /> SALA DE ESPERA</p>
              <h1>¡Ya casi<br /><span>empieza!</span></h1>
              <p className="intro-copy">Invita a tu equipo y asegúrate de que todo el mundo esté listo.</p>
              <div className="share-card">
                <div>
                  <p className="card-kicker">CÓDIGO PARA COMPARTIR</p>
                  <p className="share-code">{room.code}</p>
                </div>
                <button type="button" className="copy-button" onClick={shareRoomInvite} aria-label="Compartir invitación a la sala">
                  {copied ? '✓ ¡Listo!' : '↗ Compartir enlace'}
                </button>
              </div>
              {['localhost', '127.0.0.1', '::1'].includes(window.location.hostname) && (
                <p className="invite-note">Para que otras personas se conecten, abre esta app desde una dirección accesible para ellas. “localhost” solo funciona en tu propio equipo.</p>
              )}
              <div className="lobby-rules">
                <span>👥 {room.players.length}/12 jugadores</span>
                <span>⏱ Dibujo 45 s · Adivinanza 30 s</span>
              </div>
            </div>

            <div className="lobby-card">
              <div className="lobby-card-top">
                <div>
                  <p className="card-kicker">TU EQUIPO</p>
                  <h2>{room.players.length} {room.players.length === 1 ? 'jugador' : 'jugadores'}</h2>
                </div>
                <span className="waiting-badge"><span /> EN ESPERA</span>
              </div>
              <div className="player-list">
                {room.players.map((player, index) => (
                  <div key={player.id} className="player-row">
                    <PlayerAvatar avatar={player.avatar} />
                    <div className="min-w-0 flex-1">
                      <p className="player-name">{player.name}{player.id === playerId && <span className="you-tag">TÚ</span>}</p>
                      <p className="player-subtitle">
                        {player.id === room.hostId ? 'Anfitrión' : 'Invitado'}
                        {!player.connected && ' · Desconectado'}
                      </p>
                    </div>
                    <span className={`ready-status ${player.ready ? 'ready' : ''}`}>
                      <span>{player.ready ? '✓' : '·'}</span>{player.ready ? 'Listo' : 'Esperando'}
                    </span>
                    {index === 0 && <span className="row-sparkle">✦</span>}
                  </div>
                ))}
              </div>
              <div className="lobby-actions">
                <button type="button" onClick={toggleReady} className={`ready-button ${me?.ready ? 'ready-button-on' : ''}`}>
                  {me?.ready ? '✓  ¡Estoy listo!' : 'Marcarme listo'}
                </button>
                {isHost ? (
                  <button type="button" onClick={startGame} className="primary-button start-button" disabled={!everyoneReady}>
                    Empezar partida <span aria-hidden="true">↗</span>
                  </button>
                ) : (
                  <p className="host-hint">El anfitrión empezará cuando todos estén listos.</p>
                )}
              </div>
              {isHost && !everyoneReady && <p className="lobby-hint">Necesitan estar listos al menos 2 jugadores para empezar.</p>}
            </div>
          </section>
        )}

        {screen === 'phrase' && room && (
          <section className="play-shell">
            <div className="play-topline">
              <div><p className="card-kicker">RONDA DE APERTURA</p><p className="room-chip">SALA {room.code}</p></div>
              <div className="progress-chip"><span className="progress-dot" /> Frases iniciales</div>
            </div>
            <div className="task-card phrase-task">
              <span className="task-illustration" aria-hidden="true">💡</span>
              <p className="eyebrow"><span className="eyebrow-dot" /> CADA HISTORIA EMPIEZA AQUÍ</p>
              <h1>Escribe una frase<br /><span>para inspirar.</span></h1>
              <p className="task-description">Puede ser cualquier cosa: una escena, un personaje o una idea disparatada. Después, alguien intentará dibujarla.</p>
              {!phraseSent ? (
                <form className="phrase-form" onSubmit={submitPhrase}>
                  <label className="sr-only" htmlFor="starting-phrase">Frase inicial</label>
                  <textarea id="starting-phrase" className="text-field phrase-input" value={phrase} onChange={(event) => setPhrase(event.target.value.slice(0, 500))} placeholder="Ej. Un pulpo aprendiendo a tocar el piano…" maxLength={500} required />
                  <div className="form-bottom-row"><span>{phrase.length}/500</span><button className="primary-button" type="submit" disabled={!phrase.trim() || busy}>Enviar mi frase <span aria-hidden="true">↗</span></button></div>
                </form>
              ) : (
                <div className="submitted-card"><span>✦</span><div><strong>¡Frase enviada!</strong><p>Tu idea ya está en camino. Esperando al resto…</p></div></div>
              )}
              <div className="phrase-progress">
                <div className="progress-track"><span style={{ width: `${phraseProgress.total ? (phraseProgress.submitted / phraseProgress.total) * 100 : 0}%` }} /></div>
                <p>{phraseProgress.submitted} de {phraseProgress.total || room.players.length} frases recibidas</p>
              </div>
            </div>
          </section>
        )}

        {screen === 'game' && room && turn && (
          <section className="play-shell">
            <div className="play-topline">
              <div><p className="card-kicker">SALA {room.code}</p><p className="room-chip">Tu turno, {me?.name || name}</p></div>
              <div className="round-chip">RONDA {turn.round} <span>/ {turn.totalRounds}</span></div>
            </div>
            <div className="game-card">
              <div className="game-heading">
                <div>
                  <p className="eyebrow"><span className="eyebrow-dot" /> {turn.kind === 'draw' ? 'INTERPRETA CON UN DIBUJO' : '¿QUÉ CREES QUE ERA?'}</p>
                  <h1>{turn.kind === 'draw' ? '¡A dibujar!' : 'Adivina la idea.'}</h1>
                  <p className="task-description">{turn.kind === 'draw' ? 'Mira la pista y dibuja lo que entiendes. ¡No uses palabras!' : 'Mira el dibujo y escribe la frase que crees que representa.'}</p>
                </div>
                <div className={`timer-ring ${secondsLeft <= 10 ? 'timer-urgent' : ''}`} style={{ '--timer-progress': `${progress}%` }} aria-label={`${secondsLeft} segundos restantes`}>
                  <span>{Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')}</span>
                  <small>restantes</small>
                </div>
              </div>
              <div className="timer-track"><span className={secondsLeft <= 10 ? 'urgent-track' : ''} style={{ width: `${progress}%` }} /></div>
              <div className="prompt-card">
                <span className="prompt-label">LA PISTA QUE TE TOCÓ</span>
                <DrawingPrompt entry={turn.prompt} />
              </div>
              {turnSubmitted ? (
                <div className="submitted-card turn-waiting"><span>✦</span><div><strong>¡Entregado!</strong><p>Tu aportación está a salvo. La siguiente ronda empieza en cuanto el grupo termine.</p></div></div>
              ) : (
                <form onSubmit={submitTurn}>
                  {turn.kind === 'draw' ? (
                    <DrawingCanvas key={`draw-${turn.round}`} onChange={setDrawing} drawingRef={drawingRef} />
                  ) : (
                    <div className="guess-box">
                      <label className="field-label" htmlFor="guess-input">Tu adivinanza</label>
                      <textarea id="guess-input" className="text-field phrase-input guess-input" value={guess} onChange={(event) => setGuess(event.target.value.slice(0, 500))} placeholder="Creo que era…" maxLength={500} autoFocus />
                      <p className="character-count">{guess.length}/500</p>
                    </div>
                  )}
                  <div className="submit-row">
                    <span className="quiet-hint">{secondsLeft === 0 ? 'El tiempo terminó; avanzando…' : 'Tu turno se guarda de forma privada.'}</span>
                    <button className="primary-button" type="submit" disabled={busy || secondsLeft === 0 || (turn.kind === 'guess' && !guess.trim()) || (turn.kind === 'draw' && !drawing.strokes?.length)}>
                      {busy ? 'Enviando…' : turn.kind === 'draw' ? 'Entregar dibujo' : 'Enviar adivinanza'} <span aria-hidden="true">↗</span>
                    </button>
                  </div>
                </form>
              )}
            </div>
          </section>
        )}

        {screen === 'results' && (
          <section className="results-shell">
            <div className="results-header">
              <p className="eyebrow"><span className="eyebrow-dot" /> EL VIAJE COMPLETO</p>
              <h1>De idea a…<br /><span>¿qué pasó aquí?</span></h1>
              <p className="intro-copy">Cada paso cambió la historia. Veamos cómo terminó.</p>
            </div>
            {safeChains.length > 0 ? (
              <>
                <div className="results-grid">
                  {safeChains.map((chain, chainIndex) => {
                    const entries = Array.isArray(chain.entries) ? chain.entries : []
                    const originalPlayer = typeof chain.originalPlayer === 'string' && chain.originalPlayer.trim()
                      ? chain.originalPlayer
                      : 'Jugador desconocido'

                    return (
                      <article className="gallery-card" key={chain.id || chainIndex}>
                        <div className="gallery-top">
                          <div>
                            <p className="card-kicker">CADENA {chainIndex + 1} DE {safeChains.length}</p>
                            <h2>La idea de {originalPlayer}</h2>
                          </div>
                          <span className="gallery-counter">{entries.length} <i>pasos</i></span>
                        </div>
                        <div className="gallery-steps">
                          {entries.length === 0 ? (
                            <div className="skipped-card">Esta cadena no tiene pasos disponibles.</div>
                          ) : entries.map((entry, index) => (
                            <article className="gallery-step" key={`${entry?.playerId || 'paso'}-${index}`}>
                              <div className="step-marker"><span>{index + 1}</span>{index < entries.length - 1 && <i />}</div>
                              <div className="step-content">
                                <div className="step-heading">
                                  <span className={`step-type type-${entry?.type || 'missing'}`}>{entry?.type === 'phrase' ? 'FRASE' : entry?.type === 'drawing' ? 'DIBUJO' : entry?.type === 'guess' ? 'ADIVINANZA' : entry?.type === 'skipped' ? 'OMITIDO' : 'SIN DATOS'}</span>
                                  <span className="step-player">{typeof entry?.playerName === 'string' && entry.playerName.trim() ? entry.playerName : 'Jugador desconocido'}</span>
                                </div>
                                {!entry ? (
                                  <div className="skipped-card">Este paso no está disponible.</div>
                                ) : entry.type === 'drawing' ? (
                                  entry.content && typeof entry.content === 'object' ? (
                                    <div className="gallery-drawing"><DrawingCanvas initialDrawing={entry.content} readOnly /></div>
                                  ) : (
                                    <div className="skipped-card">Dibujo no disponible.</div>
                                  )
                                ) : entry.type === 'skipped' ? (
                                  <div className="skipped-card">Este paso se quedó en blanco. La cadena siguió adelante.</div>
                                ) : (
                                  typeof entry.content === 'string' && entry.content.trim() ? (
                                    <p className="gallery-phrase">“{entry.content}”</p>
                                  ) : (
                                    <div className="skipped-card">Frase no disponible.</div>
                                  )
                                )}
                              </div>
                            </article>
                          ))}
                        </div>
                      </article>
                    )
                  })}
                </div>
                <div className="results-footer">
                  <button type="button" className="primary-button" onClick={returnHome}>Volver al inicio <span aria-hidden="true">↗</span></button>
                </div>
              </>
            ) : (
              <div className="gallery-card empty-results"><span>🎉</span><h2>¡Partida completada!</h2><button className="primary-button" type="button" onClick={returnHome}>Volver al inicio</button></div>
            )}
          </section>
        )}
      </main>
      <footer className="relative z-10 mx-auto flex w-full max-w-7xl items-center justify-between px-5 pb-6 text-xs font-semibold text-slate-400 sm:px-8 lg:px-12">
        <Brand compact />
        <span>Hecho para reírse juntos ✦</span>
      </footer>
    </div>
  )
}

export default App
