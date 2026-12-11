# Telefono Roto

## Servidor

El servidor en `server/` usa Express y Socket.IO. Compila primero el cliente con `cd client` y `npm run build`; después ejecuta `cd server`, `npm install` y `npm start`. Por defecto escucha en el puerto `3001` y sirve `client/dist`, incluidas sus rutas de aplicación. Configura `PORT` y `CLIENT_ORIGIN` para cambiar el puerto y el origen CORS permitido. `GET /health` sirve como comprobación de disponibilidad. Para invitar a personas fuera de tu equipo o red, publica el servidor en un host accesible; los enlaces con `localhost` solo sirven en el equipo que los creó.

El protocolo Socket.IO usa `room:create` y `room:join` (payload `{ name, avatar, code? }`), `player:ready` (`{ ready }`), `game:start`, `game:phrase` (`{ text }`) y `game:submit` (`{ round, text }` para adivinar o `{ round, drawing }` para dibujar; `round` viene en `game:turn`). Las invitaciones compartidas usan `?room=ABCD` y rellenan automáticamente el código al abrir el enlace. Cada solicitud acepta un callback de confirmación con `{ ok, ... }`. El servidor emite `room:update`, `game:phrases`, `game:phrase-progress`, `game:round`, `game:turn`, y al terminar `game:results` con el historial completo de cada cadena.

Las salas y las partidas se conservan en memoria del proceso. Solo quien creó la sala puede iniciar; hacen falta al menos dos jugadores y todos deben marcarse listos. Las rondas de dibujo duran 45 segundos y las de adivinanza 30 segundos. Si alguien no entrega a tiempo, su paso queda marcado como omitido.

## Cliente

El cliente React está en `client/` y usa Vite, Tailwind CSS y `socket.io-client`. Ejecuta `cd client`, `npm install` y `npm run dev` para desarrollo; Vite reenvía Socket.IO al servidor local en `3001`. En producción, `io()` conecta automáticamente al mismo origen que sirve la página.

## Despliegue en Render

Configura un único servicio web con el directorio raíz del repositorio, comando de compilación `npm run build` y comando de inicio `npm start`. `render.yaml` incluye esta configuración y la comprobación de salud en `/health`. La compilación instala las dependencias bloqueadas de ambos proyectos, crea `client/dist` y comprueba la sintaxis del servidor. El servidor escucha en `process.env.PORT` (o en `3001` localmente) y sirve el cliente compilado.
