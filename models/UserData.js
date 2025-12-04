const mongoose = require('mongoose');

const MemorySchema = new mongoose.Schema({
    content: String,
    importance: { type: Number, default: 1 }, // 1-10
    timestamp: { type: Date, default: Date.now },
    context: String,
    type: { type: String, enum: ['INSTRUCTION', 'FACT', 'PREFERENCE', 'CONVERSATION'] }
});

const MessageSchema = new mongoose.Schema({
    role: { type: String, enum: ['user', 'assistant'] },
    content: String,
    timestamp: { type: Date, default: Date.now }
});

const UserDataSchema = new mongoose.Schema({
    userId: { type: String, required: true, unique: true },
    username: String,
    totalMessages: { type: Number, default: 0 },
    totalTokensUsed: { type: Number, default: 0 },
    lastInteraction: { type: Date, default: Date.now },
    memories: [MemorySchema],
    messages: [MessageSchema], // Store last 20 messages
    preferences: {
        type: Map,
        of: mongoose.Schema.Types.Mixed,
        default: new Map()
    },
    stats: {
        imageGenerations: { type: Number, default: 0 },
        questionsAsked: { type: Number, default: 0 },
        totalCharacters: { type: Number, default: 0 }
    }
});

module.exports = mongoose.model('UserData', UserDataSchema); 