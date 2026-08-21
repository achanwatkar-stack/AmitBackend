const express = require("express");
const fs = require("fs");
const crypto = require("crypto");
const path = require("path");

const app = express();

const PORT = process.env.PORT || 3000;
const HOST = "0.0.0.0";

const MEMORY_FILE = path.join(__dirname, "memory.json");

const ENCRYPTION_KEY = process.env.AMIT_AI_SECRET;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

app.use(express.json({ limit: "10kb" }));

// =========================================================
// SECURITY
// =========================================================

if (!ENCRYPTION_KEY) {
    console.error("ERROR: AMIT_AI_SECRET is not configured.");
    process.exit(1);
}

if (!/^[0-9a-fA-F]{64}$/.test(ENCRYPTION_KEY)) {
    console.error(
        "ERROR: AMIT_AI_SECRET must contain exactly 64 hexadecimal characters."
    );
    process.exit(1);
}

if (!GEMINI_API_KEY) {
    console.error("ERROR: GEMINI_API_KEY is not configured.");
    process.exit(1);
}

const KEY = Buffer.from(ENCRYPTION_KEY, "hex");


// =========================================================
// ENCRYPT MEMORY
// =========================================================

function encryptMemory(data) {

    const iv = crypto.randomBytes(12);

    const cipher = crypto.createCipheriv(
        "aes-256-gcm",
        KEY,
        iv
    );

    const encrypted = Buffer.concat([
        cipher.update(
            JSON.stringify(data),
            "utf8"
        ),
        cipher.final()
    ]);

    const authTag = cipher.getAuthTag();

    return JSON.stringify({
        version: 1,
        iv: iv.toString("hex"),
        tag: authTag.toString("hex"),
        data: encrypted.toString("hex")
    });
}


// =========================================================
// DECRYPT MEMORY
// =========================================================

function decryptMemory(raw) {

    const encryptedData = JSON.parse(raw);

    const iv = Buffer.from(
        encryptedData.iv,
        "hex"
    );

    const authTag = Buffer.from(
        encryptedData.tag,
        "hex"
    );

    const encrypted = Buffer.from(
        encryptedData.data,
        "hex"
    );

    const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        KEY,
        iv
    );

    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([
        decipher.update(encrypted),
        decipher.final()
    ]);

    return JSON.parse(
        decrypted.toString("utf8")
    );
}


// =========================================================
// LOAD MEMORY
// =========================================================

function loadMemory() {

    try {

        if (!fs.existsSync(MEMORY_FILE)) {
            return [];
        }

        const raw = fs.readFileSync(
            MEMORY_FILE,
            "utf8"
        );

        if (!raw.trim()) {
            return [];
        }

        try {

            const parsed = decryptMemory(raw);

            return Array.isArray(parsed.messages)
                ? parsed.messages
                : [];

        } catch {

            const oldData = JSON.parse(raw);

            return Array.isArray(oldData.messages)
                ? oldData.messages
                : [];
        }

    } catch (error) {

        console.error(
            "Memory read error:",
            error.message
        );

        return [];
    }
}


// =========================================================
// SAVE MEMORY
// =========================================================

function saveMemory(messages) {

    try {

        const encrypted = encryptMemory({
            messages: messages
        });

        const tempFile =
            MEMORY_FILE + ".tmp";

        fs.writeFileSync(
            tempFile,
            encrypted,
            "utf8"
        );

        fs.renameSync(
            tempFile,
            MEMORY_FILE
        );

    } catch (error) {

        console.error(
            "Memory save error:",
            error.message
        );
    }
}


// =========================================================
// HOME
// =========================================================

app.get("/", (req, res) => {

    res.json({
        status: "online",
        message: "Amit AI Backend is running securely!"
    });
});


// =========================================================
// HEALTH
// =========================================================

app.get("/health", (req, res) => {

    res.json({
        status: "ok"
    });
});


// =========================================================
// CHAT
// =========================================================

app.post("/chat", async (req, res) => {

    try {

        const userMessage =
            typeof req.body.message === "string"
                ? req.body.message.trim()
                : "";

        if (!userMessage) {

            return res.status(400).json({
                error: "Message is required"
            });
        }

        if (userMessage.length > 4000) {

            return res.status(413).json({
                error: "Message is too long"
            });
        }


        // =====================================================
        // MEMORY
        // =====================================================

        const messages = loadMemory();

        messages.push({
            role: "user",
            content: userMessage
        });

        const recentMessages =
            messages.slice(-10);


        // =====================================================
        // GEMINI PROMPT
        // =====================================================

        const conversation =
            recentMessages
                .map((item) => {

                    if (item.role === "assistant") {
                        return "Amit AI: " + item.content;
                    }

                    return "User: " + item.content;

                })
                .join("\n");


        const prompt =
            "You are Amit AI, a helpful personal AI assistant.\n" +
            "Remember the conversation context and answer naturally.\n\n" +
            conversation +
            "\nAmit AI:";


        // =====================================================
        // GEMINI API
        // =====================================================

        const response = await fetch(
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent?key=" +
            encodeURIComponent(GEMINI_API_KEY),
            {
                method: "POST",

                headers: {
                    "Content-Type": "application/json"
                },

                body: JSON.stringify({

                    contents: [
                        {
                            parts: [
                                {
                                    text: prompt
                                }
                            ]
                        }
                    ],

                    generationConfig: {
                        temperature: 0.5,
                        maxOutputTokens: 300
                    }
                })
            }
        );


        if (!response.ok) {

            const errorText =
                await response.text();

            throw new Error(
                "Gemini error " +
                response.status +
                ": " +
                errorText
            );
        }


        const data =
            await response.json();


        const reply =
            data?.candidates?.[0]?.content?.parts?.[0]?.text
                ?.trim();


        if (!reply) {

            throw new Error(
                "Gemini returned an empty response"
            );
        }


        // =====================================================
        // SAVE MEMORY
        // =====================================================

        messages.push({

            role: "assistant",

            content: reply
        });

        saveMemory(messages);


        // =====================================================
        // RESPONSE
        // =====================================================

        res.json({
            reply: reply
        });


    } catch (error) {

        console.error(
            "AI request error:",
            error.message
        );

        res.status(500).json({
            error: "AI request failed"
        });
    }
});


// =========================================================
// START SERVER
// =========================================================

app.listen(
    PORT,
    HOST,
    () => {

        console.log(
            `Amit AI Backend running on ${HOST}:${PORT}`
        );
    }
);