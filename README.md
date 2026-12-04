# Oro y Bitcoin Signals — versión PWA para Android

Aplicación web instalable en Android (no es todavía un APK nativo).

## Incluye
- Oro XAUUSD y Bitcoin BTCUSD.
- Temporalidades M1, M5, M15, M30, H1, H4 y D1.
- Indicadores EMA20/50/200, RSI14, MACD y ATR14.
- Puntaje heurístico de confluencia y filtro configurable (90% inicial).
- Entrada estimada, Stop Loss y TP1/TP2/TP3.
- Diseño adaptable, icono propio y modo de pantalla completa.
- Actualiza al abrir y cuando pulsas Actualizar. No consulta continuamente en segundo plano ni envía notificaciones.
- Historial local guardado en el navegador del teléfono.

## Importante
- Los precios vienen de un proveedor público externo y pueden diferir de Exness.
- El 90% es un puntaje heurístico, no una probabilidad de ganar.
- No ejecuta operaciones. La entrada en Exness es manual.
- Esta versión no es APK nativo. Para instalarla como app desde Android debe publicarse primero en una dirección HTTPS.

## Publicarla gratis desde el teléfono
1. Extrae el ZIP en tu teléfono.
2. Sube los archivos extraídos a la raíz de un repositorio nuevo en GitHub.
3. Crea un sitio Cloudflare Pages conectado a ese repositorio.
4. Selecciona framework None y directorio de salida / (raíz); publica.
5. Abre la dirección HTTPS en Chrome Android.
6. Menú ⋮ → Instalar aplicación (o Añadir a pantalla de inicio, según versión).

No hace falta introducir claves privadas ni conectar tu cuenta de Exness. Los nombres de menús pueden variar.
