/**
 * Nia - Advanced Discord AI Bot
 * Powered by Google's Generative AI (Gemini)
 * 
 * Created by:
 * - YouTube: team_blk_official (https://youtube.com/@team_blk_official)
 * - Discord: adithyadev.blk
 * - GitHub: BLKOFFICIAL (https://github.com/BLKOFFICIAL)
 * 
 * Features:
 * - Natural language conversations
 * - Image analysis
 * - Long-term memory system
 * - Contextual conversation history
 * - Server context integration
 */

require('dotenv').config();
const { Client, GatewayIntentBits, Partials, Collection, EmbedBuilder } = require('discord.js');
const { GoogleGenerativeAI, HarmCategory, HarmBlockThreshold } = require('@google/generative-ai');
const mongoose = require('mongoose');
const config = require('./config.json');
const UserData = require('./models/UserData');
const fs = require('fs');

// Connect to MongoDB
mongoose.connect(process.env.MONGODB_URI)
    .then(() => console.log('Connected to MongoDB'))
    .catch(err => console.error('MongoDB connection error:', err));

// Initialize Discord client
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildPresences,
    ],
    partials: [Partials.Channel, Partials.Message, Partials.Reaction]
});

// Initialize Google Generative AI
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({ model: "gemini-2.0-flash" });
const visionModel = genAI.getGenerativeModel({ model: "gemini-2.0-flash" });

// Initialize collections for storing data
const activeConversations = new Collection();
const messageCache = new Collection();

// Memory management functions
async function addMemory(userId, content, importance, type, context) {
    try {
        const userData = await UserData.findOne({ userId });
        if (userData) {
            userData.memories.push({ content, importance, type, context });
            // Keep only top 50 most important memories
            userData.memories.sort((a, b) => b.importance - a.importance);
            userData.memories = userData.memories.slice(0, 50);
            await userData.save();
        }
    } catch (error) {
        console.error('Error adding memory:', error);
    }
}

async function getMemories(userId) {
    try {
        const userData = await UserData.findOne({ userId });
        return userData?.memories || [];
    } catch (error) {
        console.error('Error getting memories:', error);
        return [];
    }
}

// Get detailed server info
async function getServerContext(guild) {
    if (!config.includeServerContext) return '';
    
    const channels = Array.from(guild.channels.cache.values())
        .filter(channel => channel.type === 0)
        .map(channel => ({
            name: channel.name,
            topic: channel.topic || 'No topic',
            isNsfw: channel.nsfw,
            parentName: channel.parent?.name
        }));
    
    const serverContext = {
        name: guild.name,
        description: guild.description || 'No description',
        memberCount: guild.memberCount,
        channelCount: guild.channels.cache.size
    };

    // Only include channel names if total channels is less than 70
    if (channels.length < 70) {
        serverContext.channels = channels.map(c => 
            `#${c.name}${c.isNsfw ? ' (NSFW)' : ''} in ${c.parentName || 'No Category'}`
        );
    }

    return serverContext;
}

// Get detailed user info
async function getUserInfo(member) {
    const userData = await UserData.findOne({ userId: member.id }) || { stats: {} };
    return {
        username: member.user.username,
        discriminator: member.user.discriminator,
        id: member.id,
        joinedAt: member.joinedAt,
        roles: member.roles.cache.map(r => r.name),
        stats: userData.stats,
        totalMessages: userData.totalMessages || 0
    };
}

// Command handlers
async function handleStats(message) {
    const userData = await UserData.findOne({ userId: message.author.id });
    if (!userData) {
        return message.reply('No stats available yet.');
    }

    const embed = new EmbedBuilder()
        .setTitle(`Stats for ${message.author.username}`)
        .setColor('#0099ff')
        .addFields(
            { name: 'Total Messages', value: userData.totalMessages.toString() },
            { name: 'Images Generated', value: userData.stats.imageGenerations.toString() },
            { name: 'Questions Asked', value: userData.stats.questionsAsked.toString() },
            { name: 'Total Characters', value: userData.stats.totalCharacters.toString() },
            { name: 'Important Memories', value: userData.memories.length.toString() }
        )
        .setTimestamp();

    message.reply({ embeds: [embed] });
}

async function handleClear(message) {
    await UserData.findOneAndUpdate(
        { userId: message.author.id },
        { 
            $set: { 
                memories: [], 
                messages: [],
                stats: { 
                    imageGenerations: 0, 
                    questionsAsked: 0, 
                    totalCharacters: 0 
                },
                totalMessages: 0,
                totalTokensUsed: 0
            } 
        }
    );
    message.reply('All your data has been cleared! (memories, message history, and stats)');
}

// Process AI response with retries
async function processAIResponse(response, retryCount = 0) {
    try {
        // First, clean up any markdown and get just the JSON part
        let jsonStr = response;
        if (response.includes('```json')) {
            jsonStr = response.split('```json')[1].split('```')[0];
        }
        const cleanResponse = jsonStr.replace(/```/g, '').trim();
        
        const parsed = JSON.parse(cleanResponse);
        
        if (!parsed.response || typeof parsed.response !== 'string') {
            throw new Error('Invalid response format');
        }

        // Remove any @everyone or @here mentions
        const safeResponse = parsed.response.replace(/@(everyone|here)/gi, '[mention removed]');
        
        return {
            text: safeResponse,
            memory: parsed.memory,
            generateImage: false
        };
    } catch (error) {
        console.error(`Parsing error (attempt ${retryCount + 1}/3):`, error);
        if (retryCount < 2) {
            const result = await model.generateContent(
                'Return this as valid JSON: ' + response
            );
            return processAIResponse(result.response.text(), retryCount + 1);
        }
        // If all retries failed, return a simple response
        return {
            text: "I apologize, but I'm having trouble processing that response. Could you please try again?",
            memory: null,
            generateImage: false
        };
    }
}

// Enhanced image generation
async function generateImage(prompt) {
    return { 
        success: false, 
        error: "Image generation is not available with the current API.",
        details: "Please integrate with an image generation service like DALL-E, Stability AI, or Midjourney to enable this feature."
    };
}

// Add function to manage message history
async function updateMessageHistory(userData, userMessage, botResponse) {
    try {
        // Add new messages
        userData.messages.push(
            { role: 'user', content: userMessage },
            { role: 'assistant', content: botResponse }
        );
        
        // Keep only last 20 messages
        if (userData.messages.length > 20) {
            userData.messages = userData.messages.slice(-20);
        }
        
        await userData.save();
    } catch (error) {
        console.error('Error updating message history:', error);
    }
}

// Update processMessage to handle images
async function processMessage(content, contextInfo, userData, attachments = []) {
    // Get last 20 messages from database
    const recentMessages = userData.messages || [];
    
    // Format conversation history as a string
    const formattedHistory = recentMessages.map(msg => 
        `${msg.role}: ${msg.content}`
    ).join('\n');

    // Format important memories
    const importantMemories = contextInfo.memories.map(m => 
        `[${m.type}] ${m.content} (Importance: ${m.importance})`
    ).join('\n');

    // Format server context
    const serverInfo = contextInfo.server;
    const serverContext = `Server: ${serverInfo.name}
Description: ${serverInfo.description}
Members: ${serverInfo.memberCount}
${serverInfo.channels ? `\nChannels:\n${serverInfo.channels.join('\n')}` : ''}`;

    let modelToUse = model;
    let parts = [];

    // Handle image attachments
    if (attachments.length > 0) {
        modelToUse = visionModel;
        for (const attachment of attachments) {
            if (attachment.contentType?.startsWith('image/')) {
                try {
                    const response = await fetch(attachment.url);
                    const imageData = await response.arrayBuffer();
                    parts.push({
                        inlineData: {
                            data: Buffer.from(imageData).toString('base64'),
                            mimeType: attachment.contentType
                        }
                    });
                } catch (error) {
                    console.error('Error processing image:', error);
                }
            }
        }
    }

    const promptText = `${config.personality}

Server Context:
${serverContext}

Important Memories (Long-term):
${importantMemories}

Recent Conversation (Last 20 messages):
${formattedHistory}

User Information:
- Username: ${contextInfo.user.username}

${attachments.length > 0 ? 'Image(s) attached. Please analyze them in your response.\n' : ''}
Current Message: ${content}

Instructions:
1. You are Nia, a friendly AI assistant
2. Respond naturally in conversational style
3. NEVER use @everyone or @here mentions
4. Use BOTH memories and conversation history for context
5. Format your response as valid JSON:
{
    "response": "your message here",
    "memory": {
        "content": "important info that should be remembered long-term",
        "importance": 1-10,
        "type": "INSTRUCTION|FACT|PREFERENCE|CONVERSATION"
    }
}

Note: Only include memory if there's truly important information that should be remembered long-term. Recent conversations are automatically saved separately.`;

    try {
        // Add the text prompt to parts
        parts.push({ text: promptText });

        const result = await modelToUse.generateContent(parts);
        const processed = await processAIResponse(result.response.text());
        
        if (processed.text) {
            await updateMessageHistory(userData, content, processed.text);
        }
        
        return processed;
    } catch (error) {
        console.error('Error in processMessage:', error);
        return {
            text: "I apologize, but I encountered an error. Could you please try again?",
            memory: null,
            generateImage: false
        };
    }
}

client.on('messageCreate', async message => {
    // Ignore bots and messages not in configured channel
    if (message.author.bot || message.channelId !== config.aiChannelId) return;

    // Handle commands
    if (message.content.startsWith('!')) {
        const command = message.content.toLowerCase();
        if (command === '!stats') {
            return handleStats(message);
        } else if (command === '!clear') {
            return handleClear(message);
        }
        return; // Ignore other messages starting with !
    }

    let loadingMessage = null;
    try {
        // Send loading message if animation is enabled
        if (config.responseAnimation?.enabled) {
            loadingMessage = await message.reply(
                `${config.responseAnimation.loadingEmoji} ${config.responseAnimation.loadingText}`
            );
        }

        if (config.typingIndicatorEnabled) {
            message.channel.sendTyping();
        }

        // Get or create user data
        let userData = await UserData.findOne({ userId: message.author.id });
        if (!userData) {
            userData = new UserData({
                userId: message.author.id,
                username: message.author.username
            });
        }

        // Update user stats
        userData.totalMessages++;
        userData.stats.totalCharacters += message.content.length;
        userData.lastInteraction = new Date();

        // Get context
        const serverInfo = await getServerContext(message.guild);
        const userInfo = await getUserInfo(message.member);
        const memories = await getMemories(message.author.id);

        const contextInfo = {
            server: serverInfo,
            user: userInfo,
            memories: memories.slice(-5), // Last 5 memories
        };

        // Process message with attachments
        const processed = await processMessage(
            message.content, 
            contextInfo, 
            userData,
            Array.from(message.attachments.values())
        );

        // Handle memory if provided
        if (processed.memory) {
            await addMemory(
                message.author.id,
                processed.memory.content,
                processed.memory.importance,
                processed.memory.type,
                message.content
            );
        }

        // Handle image generation
        if (processed.generateImage) {
            userData.stats.imageGenerations++;
            const imageResult = await generateImage(processed.imagePrompt || message.content);
            if (imageResult.success) {
                const response = await message.reply({ 
                    content: processed.text,
                    files: [imageResult.filename] 
                });
                fs.unlinkSync(imageResult.filename);
                if (loadingMessage) {
                    await loadingMessage.delete().catch(console.error);
                }
                return;
            } else {
                processed.text += `\n\nI apologize, but I couldn't generate the image: ${imageResult.details || imageResult.error}`;
            }
        }

        // Update and save user data
        await userData.save();

        // Send or edit response
        const responseText = processed.text;
        if (loadingMessage) {
            // Edit the loading message with the actual response
            if (responseText.length > 2000) {
                // For long messages, delete loading message and send in chunks
                await loadingMessage.delete().catch(console.error);
                for (let i = 0; i < responseText.length; i += 2000) {
                    await message.reply(responseText.substring(i, i + 2000));
                }
            } else {
                await loadingMessage.edit(responseText);
            }
        } else {
            // No loading message, send response directly
            if (responseText.length > 2000) {
                for (let i = 0; i < responseText.length; i += 2000) {
                    await message.reply(responseText.substring(i, i + 2000));
                }
            } else {
                await message.reply(responseText);
            }
        }

    } catch (error) {
        console.error('Error processing message:', error);
        if (loadingMessage) {
            try {
                await loadingMessage.delete();
            } catch (deleteError) {
                console.error('Error deleting loading message:', deleteError);
            }
        }
        try {
            await message.reply('I apologize, but I encountered an error. Could you please try again?');
        } catch (replyError) {
            console.error('Error sending error message:', replyError);
        }
    }
});

client.on('ready', () => {
    console.log(`Logged in as ${client.user.tag}!`);
    
    // Clean up old message histories periodically
    setInterval(() => {
        const now = Date.now();
        messageHistory.forEach((history, userId) => {
            if (now - history.lastUpdate > 24 * 60 * 60 * 1000) { // 24 hours
                messageHistory.delete(userId);
            }
        });
    }, 60 * 60 * 1000); // Check every hour
});

// Create a .env file if it doesn't exist
if (!fs.existsSync('.env')) {
    fs.writeFileSync('.env', 'DISCORD_TOKEN=YOUR_DISCORD_TOKEN\nGEMINI_API_KEY=YOUR_GEMINI_API_KEY\nMONGODB_URI=YOUR_MONGODB_URI');
}

client.login(process.env.DISCORD_TOKEN); 