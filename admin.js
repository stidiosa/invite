require('dotenv').config();
const { Telegraf, Markup } = require('telegraf');
const { Pool } = require('pg');
const axios = require('axios');
const cheerio = require('cheerio');
const personality = require('./personality'); // Подключаем файл с личностью

const bot = new Telegraf(process.env.BOT_TOKEN);
const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false }
});

const CHANNEL_ID = process.env.REPORT_CHANNEL_ID || process.env.CHANNEL_ID;
const ADMIN_ID = process.env.ADMIN_ID;

// --- ЛОГИКА ИИ (LM STUDIO) ---
async function askLocalAI(prompt) {
    try {
        const response = await axios.post('http://localhost:1234/v1/chat/completions', {
            model: "local-model",
            messages: [
                { role: "system", content: personality.myCharacter },
                { role: "user", content: prompt }
            ],
            temperature: 0.7
        });
        return response.data.choices[0].message.content;
    } catch (err) {
        return "❌ LM Studio не отвечает. Проверь, запущен ли сервер в LM Studio!";
    }
}

// --- ЛОГИКА ЧТЕНИЯ ССЫЛОК ---
async function readAndSaveLink(url) {
    try {
        const { data } = await axios.get(url);
        const $ = cheerio.load(data);
        const title = $('title').text() || 'Без заголовка';
        const text = $('body').text().substring(0, 500).trim();
        await pool.query(
            'INSERT INTO link_knowledge (url, title, summary) VALUES ($1, $2, $3) ON CONFLICT (url) DO NOTHING',
            [url, title, text]
        );
        return `✅ Запомнил: ${title}`;
    } catch (err) { return `❌ Ошибка: ${err.message}`; }
}

// --- УПРАВЛЕНИЕ ПРОЕКТАМИ ---
const projects = {
    fullstack: { name: "Fullstack", text: "Настройка архитектуры Express-сервера." },
    tedypoliglot: { name: "TedyPoliglot", text: "Добавлена локализация и Docker-конфиг." },
    general: { name: "GENERAL", text: "Обновлена модерация и список слов." },
    result: { name: "RESULT", text: "Все фичи залиты на продакшн." },
    invite: { name: "INVITE_LINK", text: "Генерация реферальных ссылок." }
};
const commandMap = { 'ful': 'fullstack', 'ted': 'tedypoliglot', 'gen': 'general', 'res': 'result', 'inv': 'invite' };

async function sendReport(ctx, projectKey) {
    if (ADMIN_ID && String(ctx.from.id) !== String(ADMIN_ID)) return ctx.reply('❌ Отказано!');
    const data = projects[projectKey];
    if (!data) return ctx.reply('❌ Неизвестный проект.');
    await pool.query('INSERT INTO reports (project_name, content, created_at) VALUES ($1, $2, NOW())', [projectKey, data.text]);
    try {
        await ctx.telegram.sendMessage(CHANNEL_ID, `📊 **${data.name}**\n${data.text}`, { parse_mode: 'Markdown' });
        ctx.reply(`✅ Сохранено: ${data.name}`);
    } catch (e) { ctx.reply('❌ Ошибка отправки.'); }
}

// --- КОМАНДЫ БОТА ---
bot.start((ctx) => ctx.reply('Админ-бот (AI-Agent) запущен! 🚀\nЛичность загружена. Используй /ask [вопрос] или кидай ссылку.'));

bot.command('ask', async (ctx) => {
    const prompt = ctx.message.text.split('/ask ')[1];
    if (!prompt) return ctx.reply('Напиши вопрос: /ask Как настроить базу?');
    ctx.reply('🤖 Думаю...');
    const answer = await askLocalAI(prompt);
    ctx.reply(answer);
});

bot.command('knowledge', async (ctx) => {
    const res = await pool.query('SELECT title, url FROM link_knowledge ORDER BY created_at DESC LIMIT 5');
    if (res.rows.length === 0) return ctx.reply('📭 База знаний пуста.');
    let msg = '🧠 **Твоя база знаний:**\n';
    res.rows.forEach(r => msg += `• [${r.title}](${r.url})\n`);
    ctx.reply(msg, { parse_mode: 'Markdown' });
});

bot.on('text', async (ctx, next) => {
    const text = ctx.message.text;
    if (text.startsWith('http')) {
        ctx.reply('🔍 Анализирую ссылку...');
        const result = await readAndSaveLink(text);
        return ctx.reply(result);
    }
    next();
});

bot.action(/sync_(.+)/, async (ctx) => await sendReport(ctx, ctx.match[1]));
bot.command(['ful', 'ted', 'gen', 'res', 'inv'], async (ctx) => await sendReport(ctx, commandMap[ctx.message.text.substring(1)]));

bot.launch().then(() => console.log('✅ Бот-агент запущен и личность активирована!'));