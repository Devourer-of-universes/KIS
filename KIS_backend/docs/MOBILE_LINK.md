# Связка КИС с мобильным клиентом

## Транспорт

- REST: `http://<сервер>:3000/api/...`. Адрес задаётся в одном месте — в
  `D:\CorporatMessenger\gradle.properties`, свойство `kisBaseUrl` (сейчас
  `http://192.168.200.72:3000/`). Если сеть изменилась, узнайте IP (`ipconfig`)
  и поправьте только эту строку, затем пересоберите APK.
  Для разовой сборки можно переопределить: `-PkisBaseUrl=http://<ip>:3000/`.
  Из этого же значения автоматически генерируются `BuildConfig.BASE_URL`,
  `Constants.WEB_SOCKET_URL` и `app/src/main/res/xml/network_security_config.xml`
  (там IP добавляется в whitelist, иначе Android блокирует HTTP ошибкой
  `communication not permitted by network security policy`).
- Загрузка aapt2 из Google Maven в текущем окружении падает с `Connection reset`
  (застревает `compileDebugNavigationResources`). В `gradle.properties` задан
  `android.aapt2FromMavenOverride` — локальный `aapt2.exe` из Android SDK, поэтому
  обычная команда сборки работает без дополнительных флагов:

  ```bash
  cd D:\CorporatMessenger
  .\gradlew assembleDebug --no-daemon --console=plain
  ```

  Если SDK установлен в другом месте, поправьте путь в `gradle.properties`.
- Сервер слушает `0.0.0.0:3000`; для доступа с телефона компьютер и телефон должны
  быть в одной сети, а правило Windows Firewall должно разрешать `node.exe` / порт 3000.
- WebSocket: `ws://<сервер>:3000/`, токен передаётся в `Sec-WebSocket-Protocol`.
  Браузер дополнительно использует протокол `bearer`, нативный клиент — только JWT.
- Сервер рассылает `new-message` (REST и WS отправляют сообщения одинаково) и `notification`.

## Уведомления

- `LISTEN kis_notifications`: триггер PostgreSQL отправляет событие на каждую вставку в `notifications`.
- Онлайн-пользователь получает событие по WebSocket.
- Офлайн-участникам чата создаётся уведомление `category = 'message'` с `link_type = 'chat'`.
- При включённом `internal_notifications = false` или `is_muted = true` push не отправляется.

## Push через FCM

Без credentials push не отправляется, но REST/WS и внутренние уведомления работают.
Для включения FCM задайте **один** из вариантов в `.env` (файл не коммитится):

- `FCM_SERVICE_ACCOUNT_JSON` — JSON service account одной строкой;
- `FCM_SERVICE_ACCOUNT_PATH` — путь к файлу service account (абсолютный или относительно каталога проекта).

Ожидаемые поля service account: `client_email`, `private_key`, `project_id`.
Сервер сам получает OAuth-токен и вызывает FCM v1. Секреты в логи и API-ответы не попадают.

## Регистрация устройства

- `POST /api/notifications/device-tokens` — `{ token, platform, appVersion }`.
- `GET /api/notifications/device-tokens` — список устройств; токен возвращается только в маскированном виде.
- `DELETE /api/notifications/device-tokens/:token` — деактивация устройства.

## Проверки

```bash
npm test
npm run test:security
npm run test:adversarial
node migrations/apply.js
node migrations/verify.js
```

`test:security` дополнительно проверяет REST→WS-доставку, офлайн-уведомление,
маскировку токена устройства и валидацию настроек уведомлений.

### Даты в Android-клиенте

Сервер отдаёт даты в ISO-формате (`2026-11-30T08:12:57.585Z`). Чтобы Gson не падал
с `NumberFormatException` на полях типа `Long`, в REST и WebSocket-клиентах подключён
`LenientLongAdapterFactory`: ISO-строка превращается в epoch millis. Покрыто двумя
юнит-тестами (`gradlew testDebugUnitTest`).
