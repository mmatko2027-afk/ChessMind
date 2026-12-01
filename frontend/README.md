<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

Це основний повний застосунок ChessMind: React/Vite frontend і Express API
запускаються одним сервером.

## Локальний запуск

Потрібні Node.js 20+ та npm.

```powershell
cd frontend
npm install
Copy-Item .env.example .env
npm run dev
```

Відкрийте `http://localhost:8000`.

Для production-збірки:

```powershell
npm run build
npm start
```

Вкажіть `GEMINI_API_KEY` у `.env` для живого Gemini-простого тренера.
Без ключа доступні локальний mock/fallback, шахи та інші функції.
