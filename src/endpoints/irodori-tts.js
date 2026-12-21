import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';

// 本機日語 TTS（Irodori-TTS）的轉送。服務只綁 127.0.0.1，瀏覽器不直接連，經過這裡並受登入保護。
// 位址用環境變數 IRODORI_TTS_URL 設定，預設 http://127.0.0.1:7861。
// 音色代號與參考音檔的對應由 TTS 服務自己管，這裡只轉送 { text, voice, style }（style＝演繹風格描述，可為空）。
// 合成結果存成 <使用者>/user/tts-clips/<sha1>.wav（sha1＝voice\nstyle\ntext），同一句不重複合成，之後可用 GET /clip/:id 重聽。
// 容量上限用環境變數 IRODORI_TTS_CACHE_MB 設定，預設 500；超過時刪最久沒被存取的。

export const router = express.Router();

const BASE_URL = (process.env.IRODORI_TTS_URL || 'http://127.0.0.1:7861').replace(/\/+$/, '');
const TIMEOUT_MS = 120_000;
const CACHE_MAX_BYTES = (Number(process.env.IRODORI_TTS_CACHE_MB) || 500) * 1024 * 1024;
const ID_RE = /^[0-9a-f]{40}$/;
const inflight = new Map(); // 同一個 id 同時只合成一次

const clipDir = request => path.join(request.user.directories.user, 'tts-clips');
const clipId = (voice, style, text) => crypto.createHash('sha1').update(`${voice}\n${style}\n${text}`, 'utf8').digest('hex');

/** 超過容量就依 atime 由舊到新刪（剛寫入的 keep 不刪） */
async function trimCache(dir, keep) {
    try {
        const names = (await fs.promises.readdir(dir)).filter(n => n.endsWith('.wav'));
        const files = [];
        let total = 0;
        for (const name of names) {
            const st = await fs.promises.stat(path.join(dir, name));
            files.push({ name, size: st.size, t: Math.max(st.atimeMs, st.mtimeMs) });
            total += st.size;
        }
        if (total <= CACHE_MAX_BYTES) return;
        files.sort((a, b) => a.t - b.t);
        for (const f of files) {
            if (total <= CACHE_MAX_BYTES) break;
            if (f.name === `${keep}.wav`) continue;
            await fs.promises.unlink(path.join(dir, f.name)).catch(() => { });
            total -= f.size;
        }
    } catch (error) {
        console.warn('[irodori-tts] 清理快取失敗:', error.message);
    }
}

router.get('/health', async (_request, response) => {
    try {
        const res = await fetch(`${BASE_URL}/health`, { signal: AbortSignal.timeout(5_000) });
        response.status(res.status).type('application/json').send(await res.text());
    } catch (error) {
        response.status(503).json({ ok: false, error: `TTS 服務連不上：${error.message}` });
    }
});

router.get('/voices', async (_request, response) => {
    try {
        const res = await fetch(`${BASE_URL}/voices`, { signal: AbortSignal.timeout(5_000) });
        response.status(res.status).type('application/json').send(await res.text());
    } catch (error) {
        response.status(503).json({ error: `TTS 服務連不上：${error.message}` });
    }
});

router.get('/clip/:id', async (request, response) => {
    const id = String(request.params.id ?? '');
    if (!ID_RE.test(id)) return response.sendStatus(400);
    // dataRoot 可能是相對路徑（預設 ./data），sendFile 要給絕對的 root
    const dir = path.resolve(clipDir(request));
    const name = `${id}.wav`;
    const file = path.join(dir, name);
    try {
        const { mtime } = await fs.promises.stat(file);
        // 讓 trimCache 看得到最近有人聽
        fs.promises.utimes(file, new Date(), mtime).catch(() => { });
    } catch {
        return response.sendStatus(404);
    }
    response.setHeader('X-Clip-Id', id);
    return response.type('audio/wav').sendFile(name, { root: dir, dotfiles: 'allow' });
});

router.post('/synthesize', async (request, response) => {
    const text = String(request.body?.text ?? '');
    const voice = String(request.body?.voice ?? '');
    const style = String(request.body?.style ?? '');
    if (!text.trim() || !voice) {
        return response.status(400).json({ error: 'text 和 voice 都要有' });
    }

    const dir = clipDir(request);
    const id = clipId(voice, style, text);
    const file = path.join(dir, `${id}.wav`);
    try {
        // 已經合成過就直接給
        try {
            const cached = await fs.promises.readFile(file);
            response.setHeader('X-Clip-Id', id);
            return response.type('audio/wav').send(cached);
        } catch { /* 沒有就合成 */ }

        if (!inflight.has(id)) {
            inflight.set(id, (async () => {
                const res = await fetch(`${BASE_URL}/synthesize`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json; charset=utf-8' },
                    body: JSON.stringify({ text, voice, style }),
                    signal: AbortSignal.timeout(TIMEOUT_MS),
                });
                const type = res.headers.get('content-type') || 'application/octet-stream';
                const body = Buffer.from(await res.arrayBuffer());
                if (res.ok && /audio\//i.test(type)) {
                    await fs.promises.mkdir(dir, { recursive: true });
                    const tmp = `${file}.${process.pid}.tmp`;
                    await fs.promises.writeFile(tmp, body);
                    await fs.promises.rename(tmp, file);
                    trimCache(dir, id);
                }
                return { status: res.status, type, body, saved: res.ok && /audio\//i.test(type) };
            })().finally(() => inflight.delete(id)));
        }
        const out = await inflight.get(id);
        if (out.saved) response.setHeader('X-Clip-Id', id);
        return response.status(out.status).type(out.type).send(out.body);
    } catch (error) {
        console.warn('[irodori-tts] 轉送失敗:', error.message);
        return response.status(503).json({ error: `TTS 服務連不上：${error.message}` });
    }
});
