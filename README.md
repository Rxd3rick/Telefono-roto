# Telefono Roto

## Servidor

El servidor en `server/` usa Express y Socket.IO. Ejecuta `cd server`, `npm install` y `npm start`; por defecto escucha en el puerto `3001`. Configura `PORT` y `CLIENT_ORIGIN` para cambiar el puerto y el origen CORS permitido. `GET /health` sirve como comprobación de disponibilidad.

El protocolo Socket.IO usa `room:create` y `room:join` (payload `{ name, avatar, code? }`), `player:ready` (`{ ready }`), `game:start`, `game:phrase` (`{ text }`) y `game:submit` (`{ round, text }` para adivinar o `{ round, drawing }` para dibujar; `round` viene en `game:turn`). Cada solicitud acepta un callback de confirmación con `{ ok, ... }`. El servidor emite `room:update`, `game:phrases`, `game:phrase-progress`, `game:round`, `game:turn`, y al terminar `game:results` con el historial completo de cada cadena.

Las salas y las partidas se conservan en memoria del proceso. Solo quien creó la sala puede iniciar; hacen falta al menos dos jugadores y todos deben marcarse listos. Las rondas de dibujo duran 45 segundos y las de adivinanza 30 segundos. Si alguien no entrega a tiempo, su paso queda marcado como omitido.

## Cliente

El cliente React está en `client/` y usa Vite, Tailwind CSS y `socket.io-client`. Ejecuta `cd client`, `npm install` y `npm run dev`; conecta al servidor en `http://localhost:3001` por defecto. Para otro host, define `VITE_SERVER_URL` antes de iniciar Vite.
