require('dotenv').config();
const { Telegraf } = require('telegraf');
const { Pool } = require('pg');
const axios = require('axios');
const cheerio = require('cheerio');

// --- Проверка обязательных переменных окружения ---
const requiredEnv = ['BOT_TOKEN', 'DATABASE_URL', 'REPORT_CHANNEL_ID', 'ADMIN_ID'];
for (const env of requiredEnv) {
    if (!process.env[env]) {
        console.error(`❌ Ошибка: переменная окружения ${env} не задана!`);
        process.exit(1);
    }
}

const bot = new Telegraf(process.env.BOT_TOKEN);
const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false }
});

const CHANNEL_ID = process.env.REPORT_CHANNEL_ID;
const ADMIN_ID = parseInt(process.env.ADMIN_ID, 10);

// --- Создание таблицы, если её нет ---
(async () => {
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS link_knowledge (
                id SERIAL PRIMARY KEY,
                url TEXT UNIQUE NOT NULL,
                title TEXT,
                summary TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);
        console.log('✅ Таблица link_knowledge проверена/создана.');
    } catch (err) {
        console.error('❌ Ошибка создания таблицы:', err.message);
        process.exit(1);
    }
})();

// --- 1. Модуль ИИ (LM Studio) с таймаутом ---
async function askAI(prompt) {
    try {
        const response = await axios.post(
            'http://localhost:1234/v1/chat/completions',
            {
                model: 'local-model',
                messages: [{ role: 'user', content: prompt }]
            },
            { timeout: 30000 }
        );
        return response.data.choices[0].message.content;
    } catch (err) {
        console.error('Ошибка LM Studio:', err.message);
        return '⚠️ Ошибка связи с LM Studio. Убедись, что сервер запущен!';
    }
}

// --- 2. Обработка ссылок (Парсинг) ---
async function readAndSaveLink(url) {
    try {
        const { data } = await axios.get(url, { timeout: 10000 });
        const $ = cheerio.load(data);
        const title = $('title').text().trim() || 'Без заголовка';
        const paragraphs = $('p').map((i, el) => $(el).text().trim()).get();
        const bodyText = paragraphs.join(' ') || $('body').text().trim();
        const summary = bodyText.substring(0, 300).trim();

        await pool.query(
            'INSERT INTO link_knowledge (url, title, summary) VALUES ($1, $2, $3) ON CONFLICT (url) DO NOTHING',
            [url, title, summary]
        );
        return `✅ Запомнил: ${title}`;
    } catch (err) {
        console.error('Ошибка парсинга:', err.message);
        return `❌ Ошибка при чтении: ${err.message}`;
    }
}

// --- 3. Команды управления ---

bot.start((ctx) => ctx.reply('Админ-бот (AI-Agent) запущен! 🚀'));

bot.command('knowledge', async (ctx) => {
    try {
        const res = await pool.query(
            'SELECT title, url FROM link_knowledge ORDER BY created_at DESC LIMIT 5'
        );
        if (res.rows.length === 0) return ctx.reply('📭 База знаний пуста.');
        const msg = res.rows.map(r => `• [${r.title}](${r.url})`).join('\n');
        ctx.reply(`🧠 **Твоя база знаний:**\n${msg}`, { parse_mode: 'Markdown' });
    } catch (err) {
        console.error(err);
        ctx.reply('❌ Ошибка при получении данных из БД.');
    }
});

bot.command('find', async (ctx) => {
    const keyword = ctx.message.text.split(' ').slice(1).join(' ');
    if (!keyword) return ctx.reply('⚠️ Введи слово для поиска, например: /find код');

    try {
        const res = await pool.query(
            'SELECT title, url FROM link_knowledge WHERE title ILIKE $1 OR summary ILIKE $1 LIMIT 5',
            [`%${keyword}%`]
        );
        if (res.rows.length === 0) return ctx.reply('🔍 Ничего не нашел.');
        const msg = res.rows.map(r => `• [${r.title}](${r.url})`).join('\n');
        ctx.reply(`🔎 **Результаты для "${keyword}":**\n${msg}`, { parse_mode: 'Markdown' });
    } catch (err) {
        console.error(err);
        ctx.reply('❌ Ошибка поиска.');
    }
});

bot.command('ask', async (ctx) => {
    const prompt = ctx.message.text.split(' ').slice(1).join(' ');
    if (!prompt) return ctx.reply('Напиши вопрос после /ask');
    const answer = await askAI(prompt);
    ctx.reply(answer);
});

bot.command('post', async (ctx) => {
    if (ctx.from.id !== ADMIN_ID) return ctx.reply('❌ Отказано!');
    const content = ctx.message.text.split(' ').slice(1).join(' ');
    if (!content) return ctx.reply('⚠️ Напиши текст после /post');
    try {
        await bot.telegram.sendMessage(CHANNEL_ID, content, { parse_mode: 'Markdown' });
        ctx.reply('✅ Опубликовано в канал!');
    } catch (e) {
        console.error('Ошибка публикации:', e.message);
        ctx.reply('❌ Ошибка публикации.');
    }
});

bot.on('text', async (ctx) => {
    const text = ctx.message.text;
    if (text.startsWith('http') && !text.startsWith('/')) {
        ctx.reply('🔍 Анализирую ссылку...');
        const result = await readAndSaveLink(text);
        ctx.reply(result);
    }
});

bot.launch()
    .then(() => console.log('✅ Бот-агент запущен!'))
    .catch(err => {
        console.error('❌ Ошибка запуска бота:', err);
        process.exit(1);
    });

process.once('SIGINT', () => {
    bot.stop('SIGINT');
    pool.end();
});
process.once('SIGTERM', () => {
    bot.stop('SIGTERM');
    pool.end();
});