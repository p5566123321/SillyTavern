import express from 'express';

// 本機日語 TTS（Irodori-TTS）的轉送。服務只綁 127.0.0.1，瀏覽器不直接連，經過這裡並受登入保護。
// 位址用環境變數 IRODORI_TTS_URL 設定，預設 http://127.0.0.1:7861。
// 音色代號與參考音檔的對應由 TTS 服務自己管，這裡只轉送 { text, voice, style }（style＝演繹風格描述，可為空）。

export const router = express.Router();

const BASE_URL = (process.env.IRODORI_TTS_URL || 'http://127.0.0.1:7861').replace(/\/+$/, '');
const TIMEOUT_MS = 120_000;

router.get('/health', async (_request, response) => {
    try {
        const res = await fetch(`${BASE_URL}/health`, { signal: AbortSignal.timeout(5_000) });
        response.status(res.status).type('application/json').send(await res.text());
    } catch (error) {
        response.status(503).json({ ok: false, error: `TTS 服務連不上：${error.message}` });
    }
});

router.post('/synthesize', async (request, response) => {
    const text = String(request.body?.text ?? '');
    const voice = String(request.body?.voice ?? '');
    const style = String(request.body?.style ?? '');
    if (!text.trim() || !voice) {
        return response.status(400).json({ error: 'text 和 voice 都要有' });
    }

    try {
        const res = await fetch(`${BASE_URL}/synthesize`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
            body: JSON.stringify({ text, voice, style }),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const type = res.headers.get('content-type') || 'application/octet-stream';
        const body = Buffer.from(await res.arrayBuffer());
        response.status(res.status).type(type).send(body);
    } catch (error) {
        console.warn('[irodori-tts] 轉送失敗:', error.message);
        response.status(503).json({ error: `TTS 服務連不上：${error.message}` });
    }
});
