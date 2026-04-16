const { Telegraf, Markup } = require('telegraf');
const nodemailer = require('nodemailer');
const Imap = require('node-imap');
const { simpleParser } = require('mailparser');
const fs = require('fs');
require('dotenv').config();

const bot = new Telegraf(process.env.BOT_TOKEN);

// ================= DATABASE LOKAL =================
const USERS_FILE = './users.json';

function loadUsers() {
    if (!fs.existsSync(USERS_FILE)) {
        fs.writeFileSync(USERS_FILE, JSON.stringify([]));
    }
    return JSON.parse(fs.readFileSync(USERS_FILE));
}

function saveUsers(users) {
    fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2));
}

function getUser(userId) {
    return loadUsers().find(u => u.userId === userId);
}

function upsertUser(data) {
    const users = loadUsers();
    const index = users.findIndex(u => u.userId === data.userId);

    if (index !== -1) {
        users[index] = { ...users[index], ...data };
        saveUsers(users);
        return { user: users[index], isNew: false };
    } else {
        const newUser = { ...data, step: 'idle' };
        users.push(newUser);
        saveUsers(users);
        return { user: newUser, isNew: true };
    }
}

function updateUser(userId, data) {
    const users = loadUsers();
    const index = users.findIndex(u => u.userId === userId);
    if (index !== -1) {
        users[index] = { ...users[index], ...data };
        saveUsers(users);
    }
}

function getAllUsers() {
    return loadUsers();
}

// ================= NODEMAILER =================
const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: process.env.SENDER_EMAIL,
        pass: process.env.SENDER_PASS
    }
});

// ================= CEK JOIN =================
async function cekJoin(ctx) {
    const list = [process.env.CHANNEL_1, process.env.CHANNEL_2, process.env.GROUP_1];
    for (const link of list) {
        try {
            const member = await ctx.telegram.getChatMember(link, ctx.from.id);
            if (['left', 'kicked'].includes(member.status)) return false;
        } catch (e) {
            return false;
        }
    }
    return true;
}

// ================= COMMAND START =================
bot.start(async (ctx) => {
    const joined = await cekJoin(ctx);
    if (!joined) {
        return ctx.reply(
            "SILAHKAN JOIN GROUP DAN CHANNEL DIBAWAH INI AGAR BISA MENGGUNAKAN BOT",
            Markup.inlineKeyboard([
                [Markup.button.url("Channel 1", `https://t.me/${process.env.CHANNEL_1.replace('@','')}`)],
                [Markup.button.url("Channel 2", `https://t.me/${process.env.CHANNEL_2.replace('@','')}`)],
                [Markup.button.url("Group", `https://t.me/${process.env.GROUP_1.replace('@','')}`)]
            ])
        );
    }

    const { isNew } = upsertUser({
        userId: ctx.from.id,
        username: ctx.from.username
    });

    if (isNew) {
        bot.telegram.sendMessage(
            process.env.OWNER_ID,
            `🔔 *User Baru:* @${ctx.from.username || 'NoUsername'} (${ctx.from.id})`,
            { parse_mode: 'Markdown' }
        );
    }

    await ctx.replyWithVideo("https://files.catbox.moe/c0ubzi.mp4", {
        caption: "HALO SELAMAT DATANG DI BOT JASTEB FREE\nPlease select the menu below",
        ...Markup.inlineKeyboard([
            [Markup.button.callback("✉️ JASTEB", "jasteb_action")]
        ])
    });
});

// ================= ACTION JASTEB =================
bot.action("jasteb_action", async (ctx) => {
    updateUser(ctx.from.id, { step: 'waiting_email' });
    await ctx.editMessageCaption("✉️ SILAHKAN KIRIM EMAIL TARGET ANDA");
});

// ================= HANDLING TEXT =================
bot.on('text', async (ctx) => {
    const user = getUser(ctx.from.id);

    // Broadcast Owner
    if (
        ctx.from.id == process.env.OWNER_ID &&
        ctx.message.text.startsWith('/broadcast')
    ) {
        const pesan = ctx.message.text.replace('/broadcast', '').trim();
        if (!pesan) return ctx.reply("❌ Masukkan pesan broadcast!");

        const allUsers = getAllUsers();
        let sukses = 0;

        for (const u of allUsers) {
            try {
                await bot.telegram.sendMessage(u.userId, pesan);
                sukses++;
            } catch (e) {}
        }

        return ctx.reply(`✅ Broadcast terkirim ke ${sukses} user.`);
    }

    // Input Email Target
    if (user?.step === 'waiting_email') {
        const emailTarget = ctx.message.text.trim();
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

        if (!emailRegex.test(emailTarget)) {
            return ctx.reply("❌ Format email tidak valid!");
        }

        updateUser(ctx.from.id, {
            targetEmail: emailTarget,
            step: 'monitoring'
        });

        ctx.reply(
            `✅ Target tersimpan: ${emailTarget}\nMonitoring spam dari ${process.env.MONITOR_EMAIL} sedang berjalan...`
        );

        startMonitoring(ctx.from.id, emailTarget);
    }
});

// ================= ENGINE MONITORING (IMAP) =================
function startMonitoring(chatId, targetEmail) {
    const imap = new Imap({
        user: process.env.MONITOR_EMAIL,
        password: process.env.MONITOR_PASS,
        host: 'imap.gmail.com',
        port: 993,
        tls: true,
        tlsOptions: { rejectUnauthorized: false }
    });

    imap.once('ready', () => {
        imap.openBox('[Gmail]/Spam', false, (err, box) => {
            if (err) {
                console.log("Folder [Gmail]/Spam tidak ditemukan, mencoba 'Spam'");
                imap.openBox('Spam', false, (err2, box2) => {
                    if (err2) return console.log("Folder Spam tidak ditemukan");
                    listenForMail(imap, box2, chatId, targetEmail);
                });
            } else {
                listenForMail(imap, box, chatId, targetEmail);
            }
        });
    });

    imap.once('error', (err) => console.log('IMAP Error:', err));
    imap.connect();
}

function listenForMail(imap, box, chatId, targetEmail) {
    console.log(`📡 Monitoring started for chatId ${chatId}`);

    imap.on('mail', () => {
        const f = imap.seq.fetch(`${box.messages.total}:*`, { bodies: '' });

        f.on('message', (msg) => {
            msg.on('body', (stream) => {
                simpleParser(stream, async (err, parsed) => {
                    if (err) return console.log(err);

                    try {
                        await transporter.sendMail({
                            from: process.env.SENDER_EMAIL,
                            to: targetEmail,
                            subject: parsed.subject || "No Subject",
                            text: parsed.text || "Isi email kosong"
                        });

                        await bot.telegram.sendMessage(
                            chatId,
                            `📧 *SPAM DETECTED!*\n\n*Dari:* ${parsed.from?.text}\n*Subjek:* ${parsed.subject}\n*Status:* Berhasil di-forward ke ${targetEmail}`,
                            { parse_mode: 'Markdown' }
                        );
                    } catch (error) {
                        console.log("Gagal mengirim email:", error);
                    }
                });
            });
        });
    });
}

// ================= START BOT =================
bot.launch();
console.log("🚀 Bot Jasteb Ready!");

// Graceful Stop
process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
