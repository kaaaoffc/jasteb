const { Telegraf, Markup } = require('telegraf');
const mongoose = require('mongoose');
const nodemailer = require('nodemailer');
const Imap = require('node-imap');
const { simpleParser } = require('mailparser');
require('dotenv').config();

const bot = new Telegraf(process.env.BOT_TOKEN);

// --- KONEKSI DATABASE ---
mongoose.connect(process.env.MONGO_URL)
    .then(() => console.log("✅ MongoDB Connected"))
    .catch(err => console.error("❌ MongoDB Error:", err));

const User = mongoose.model('User', new mongoose.Schema({
    userId: { type: Number, unique: true },
    username: String,
    targetEmail: String,
    step: { type: String, default: 'idle' }
}));

// --- CONFIG NODEMAILER (Untuk Kirim ke Target) ---
const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: process.env.SENDER_EMAIL,
        pass: process.env.SENDER_PASS
    }
});

// --- FUNGSI CEK JOIN ---
async function cekJoin(ctx) {
    const list = [process.env.CHANNEL_1, process.env.CHANNEL_2, process.env.GROUP_1];
    for (const link of list) {
        try {
            const member = await ctx.telegram.getChatMember(link, ctx.from.id);
            if (['left', 'kicked', 'null'].includes(member.status)) return false;
        } catch (e) { return false; }
    }
    return true;
}

// --- COMMAND START ---
bot.start(async (ctx) => {
    const joined = await cekJoin(ctx);
    if (!joined) {
        return ctx.reply("SILAHKAN JOIN GROUP DAN CHANNEL DIBAWAH INI AGAR BISA MENGGUNAKAN BOT", Markup.inlineKeyboard([
            [Markup.button.url("Channel 1", `https://t.me/${process.env.CHANNEL_1.replace('@','')}`)],
            [Markup.button.url("Channel 2", `https://t.me/${process.env.CHANNEL_2.replace('@','')}`)],
            [Markup.button.url("Group", `https://t.me/${process.env.GROUP_1.replace('@','')}`)]
        ]));
    }

    // Notifikasi Owner
    const user = await User.findOneAndUpdate(
        { userId: ctx.from.id },
        { userId: ctx.from.id, username: ctx.from.username },
        { upsert: true, new: true }
    );
    
    if (user.isNew) {
        bot.telegram.sendMessage(process.env.OWNER_ID, `🔔 *User Baru:* @${ctx.from.username} (${ctx.from.id})`);
    }

    await ctx.replyWithVideo("https://files.catbox.moe/c0ubzi.mp4", {
        caption: "HALO SELAMAT DATANG DI BOT JASTEB FREE\nPlease select the menu below",
        ...Markup.inlineKeyboard([[Markup.button.callback("✉️ JASTEB", "jasteb_action")]])
    });
});

// --- ACTION JASTEB ---
bot.action("jasteb_action", async (ctx) => {
    await User.updateOne({ userId: ctx.from.id }, { step: 'waiting_email' });
    await ctx.editMessageCaption("✉️ SILAHKAN KIRIM EMAIL TARGET ANDA");
});

// --- HANDLING INPUT & BROADCAST ---
bot.on('text', async (ctx) => {
    const user = await User.findOne({ userId: ctx.from.id });

    // Fitur Broadcast Owner
    if (ctx.from.id == process.env.OWNER_ID && ctx.message.text.startsWith('/broadcast')) {
        const pesan = ctx.message.text.split('/broadcast ')[1];
        const all = await User.find();
        all.forEach(u => bot.telegram.sendMessage(u.userId, pesan).catch(() => {}));
        return ctx.reply("✅ Broadcast terkirim ke semua user.");
    }

    // Input Email Target
    if (user?.step === 'waiting_email') {
        const emailTarget = ctx.message.text.trim();
        if (!emailTarget.includes('@')) return ctx.reply("❌ Format email salah!");

        await User.updateOne({ userId: ctx.from.id }, { targetEmail: emailTarget, step: 'monitoring' });
        ctx.reply(`✅ Target tersimpan: ${emailTarget}\nMonitoring spam dari nokosindoo13@gmail.com sedang berjalan...`);
        
        startMonitoring(ctx.from.id, emailTarget);
    }
});

// --- ENGINE MONITORING (IMAP) ---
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
        // Membuka folder Spam (Gmail biasanya pakai '[Gmail]/Spam')
        imap.openBox('[Gmail]/Spam', false, (err, box) => {
            if (err) {
                // Fallback jika nama folder berbeda
                imap.openBox('Spam', false, (err2) => {
                    if (err2) console.log("Folder Spam tidak ketemu");
                });
            }

            console.log(`Monitoring started for ${chatId}`);

            imap.on('mail', () => {
                const f = imap.seq.fetch(box.messages.total + ':*', { bodies: '' });
                f.on('message', (msg) => {
                    msg.on('body', (stream) => {
                        simpleParser(stream, async (err, parsed) => {
                            // 1. Kirim ke Target via Kaaahosting
                            await transporter.sendMail({
                                from: process.env.SENDER_EMAIL,
                                to: targetEmail,
                                subject: parsed.subject || "No Subject",
                                text: parsed.text || "Isi email kosong"
                            });

                            // 2. Notif ke Telegram User
                            bot.telegram.sendMessage(chatId, `📧 *SPAM DETECTED!* \n\n*Dari:* ${parsed.from.text}\n*Subjek:* ${parsed.subject}\n*Status:* Berhasil di-forward ke ${targetEmail}`, { parse_mode: 'Markdown' });
                        });
                    });
                });
            });
        });
    });

    imap.once('error', (err) => console.log('IMAP Error:', err));
    imap.connect();
}

bot.launch();
console.log("🚀 Bot Jasteb Ready!");
