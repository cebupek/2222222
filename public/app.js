// Application State
let currentUser = null;
let ws = null;
let currentChat = null;
let chats = [];
let onlineUsers = [];
let peerConnections = new Map();
let localStream = null;
let inCall = false;

// Initialize app
document.addEventListener('DOMContentLoaded', () => {
    initSearchDB();
    syncSearchDBWithUsers();
    loadTheme();
    loadUserSession();
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('/sw.js')
            .then(() => console.log('Service Worker registered'))
            .catch(err => console.error('SW registration failed:', err));
    }
});

// ============ AUTHENTICATION ============

// Search Database Functions
function initSearchDB() {
    // Initialize search database if not exists
    if (!localStorage.getItem('usernames_db')) {
        localStorage.setItem('usernames_db', JSON.stringify([]));
    }
}

function addUsernameToSearchDB(username) {
    const db = JSON.parse(localStorage.getItem('usernames_db') || '[]');
    if (!db.includes(username)) {
        db.push(username);
        localStorage.setItem('usernames_db', JSON.stringify(db));
        console.log('Логин добавлен в базу поиска:', username);
    }
}

function searchUsernameInDB(query) {
    const db = JSON.parse(localStorage.getItem('usernames_db') || '[]');
    console.log('База данных логинов:', db);
    
    // Search case-insensitive
    const found = db.find(username => 
        username.toLowerCase() === query.toLowerCase()
    );
    
    return found || null;
}

function syncSearchDBWithUsers() {
    // Sync search database with existing users (for backward compatibility)
    const users = JSON.parse(localStorage.getItem('users') || '{}');
    const db = JSON.parse(localStorage.getItem('usernames_db') || '[]');
    
    let updated = false;
    Object.keys(users).forEach(username => {
        if (!db.includes(username)) {
            db.push(username);
            updated = true;
        }
    });
    
    if (updated) {
        localStorage.setItem('usernames_db', JSON.stringify(db));
        console.log('База данных логинов синхронизирована:', db);
    }
}

function showLogin() {
    document.getElementById('loginForm').classList.remove('hidden');
    document.getElementById('registerForm').classList.add('hidden');
}

function showRegister() {
    document.getElementById('loginForm').classList.add('hidden');
    document.getElementById('registerForm').classList.remove('hidden');
}

function register() {
    const username = document.getElementById('regUsername').value.trim();
    const password = document.getElementById('regPassword').value;
    const hint = document.getElementById('regHint').value.trim();

    if (!username || !password) {
        alert('Заполните все поля');
        return;
    }

    const users = JSON.parse(localStorage.getItem('users') || '{}');
    
    if (users[username]) {
        alert('Пользователь уже существует');
        return;
    }

    // Generate encryption keys
    generateKeyPair().then(keys => {
        users[username] = {
            password: hashPassword(password),
            hint: hint,
            publicKey: keys.publicKey,
            privateKey: keys.privateKey,
            avatar: null,
            createdAt: Date.now()
        };

        localStorage.setItem('users', JSON.stringify(users));
        
        // Add username to search database
        addUsernameToSearchDB(username);
        
        alert('Регистрация успешна! Теперь вы можете войти.');
        showLogin();
    });
}

function login() {
    const username = document.getElementById('loginUsername').value.trim();
    const password = document.getElementById('loginPassword').value;

    if (!username || !password) {
        alert('Заполните все поля');
        return;
    }

    const users = JSON.parse(localStorage.getItem('users') || '{}');
    const user = users[username];

    if (!user || user.password !== hashPassword(password)) {
        alert('Неверный логин или пароль');
        return;
    }

    currentUser = {
        username: username,
        ...user
    };

    localStorage.setItem('currentUser', JSON.stringify(currentUser));
    startApp();
}

function logout() {
    if (confirm('Вы уверены, что хотите выйти?')) {
        if (ws) ws.close();
        localStorage.removeItem('currentUser');
        location.reload();
    }
}

function loadUserSession() {
    const saved = localStorage.getItem('currentUser');
    if (saved) {
        currentUser = JSON.parse(saved);
        startApp();
    }
}

function hashPassword(password) {
    // Simple hash for demo - in production use proper hashing
    let hash = 0;
    for (let i = 0; i < password.length; i++) {
        const char = password.charCodeAt(i);
        hash = ((hash << 5) - hash) + char;
        hash = hash & hash;
    }
    return hash.toString(36);
}

// ============ APP INITIALIZATION ============

function startApp() {
    document.getElementById('authScreen').classList.add('hidden');
    document.getElementById('appScreen').classList.remove('hidden');
    
    document.getElementById('currentUsername').textContent = currentUser.username;
    document.getElementById('userAvatar').textContent = currentUser.username[0].toUpperCase();
    
    loadChats();
    connectWebSocket();
}

function connectWebSocket() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}`;
    
    ws = new WebSocket(wsUrl);
    
    ws.onopen = () => {
        console.log('WebSocket connected');
        ws.send(JSON.stringify({
            type: 'register',
            userId: currentUser.username
        }));
    };
    
    ws.onmessage = (event) => {
        const data = JSON.parse(event.data);
        handleWebSocketMessage(data);
    };
    
    ws.onclose = () => {
        console.log('WebSocket disconnected');
        setTimeout(connectWebSocket, 3000);
    };
    
    ws.onerror = (error) => {
        console.error('WebSocket error:', error);
    };
}

function handleWebSocketMessage(data) {
    switch (data.type) {
        case 'online_users':
            onlineUsers = data.users;
            updateOnlineStatus();
            break;
        case 'message':
            receiveMessage(data);
            break;
        case 'signal':
            handleSignal(data);
            break;
        case 'broadcast':
            receiveBroadcastMessage(data);
            break;
    }
}

// ============ ENCRYPTION ============

async function generateKeyPair() {
    // Generate RSA key pair for E2E encryption
    const keyPair = await crypto.subtle.generateKey(
        {
            name: "RSA-OAEP",
            modulusLength: 2048,
            publicExponent: new Uint8Array([1, 0, 1]),
            hash: "SHA-256"
        },
        true,
        ["encrypt", "decrypt"]
    );
    
    const publicKey = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
    const privateKey = await crypto.subtle.exportKey("jwk", keyPair.privateKey);
    
    return {
        publicKey: JSON.stringify(publicKey),
        privateKey: JSON.stringify(privateKey)
    };
}

async function encryptMessage(message, publicKeyJwk) {
    try {
        const publicKey = await crypto.subtle.importKey(
            "jwk",
            JSON.parse(publicKeyJwk),
            { name: "RSA-OAEP", hash: "SHA-256" },
            true,
            ["encrypt"]
        );
        
        const encoded = new TextEncoder().encode(message);
        const encrypted = await crypto.subtle.encrypt(
            { name: "RSA-OAEP" },
            publicKey,
            encoded
        );
        
        return btoa(String.fromCharCode(...new Uint8Array(encrypted)));
    } catch (error) {
        console.error('Encryption error:', error);
        return message; // Fallback to unencrypted
    }
}

async function decryptMessage(encryptedMessage, privateKeyJwk) {
    try {
        const privateKey = await crypto.subtle.importKey(
            "jwk",
            JSON.parse(privateKeyJwk),
            { name: "RSA-OAEP", hash: "SHA-256" },
            true,
            ["decrypt"]
        );
        
        const encrypted = Uint8Array.from(atob(encryptedMessage), c => c.charCodeAt(0));
        const decrypted = await crypto.subtle.decrypt(
            { name: "RSA-OAEP" },
            privateKey,
            encrypted
        );
        
        return new TextDecoder().decode(decrypted);
    } catch (error) {
        console.error('Decryption error:', error);
        return encryptedMessage; // Fallback
    }
}

// ============ CHAT MANAGEMENT ============

function loadChats() {
    const savedChats = localStorage.getItem(`chats_${currentUser.username}`);
    chats = savedChats ? JSON.parse(savedChats) : [];
    renderChatsList();
}

function saveChats() {
    localStorage.setItem(`chats_${currentUser.username}`, JSON.stringify(chats));
}

function renderChatsList() {
    const container = document.getElementById('chatsList');
    container.innerHTML = '';
    
    const filteredChats = chats.filter(chat => !chat.hidden);
    
    if (filteredChats.length === 0) {
        container.innerHTML = '<p style="text-align: center; color: var(--text-muted); padding: 20px;">Нет чатов</p>';
        return;
    }
    
    filteredChats.forEach(chat => {
        const div = document.createElement('div');
        div.className = 'chat-item' + (currentChat?.id === chat.id ? ' active' : '');
        div.onclick = () => openChat(chat.id);
        
        const lastMessage = chat.messages?.[chat.messages.length - 1];
        const unreadCount = chat.messages?.filter(m => !m.read && m.sender !== currentUser.username).length || 0;
        
        div.innerHTML = `
            <div class="chat-avatar">${chat.name[0].toUpperCase()}</div>
            <div class="chat-info">
                <h4>${chat.name}</h4>
                <p>${lastMessage ? (lastMessage.text?.substring(0, 30) || '📎 Файл') : 'Нет сообщений'}</p>
            </div>
            <div class="chat-meta">
                ${lastMessage ? `<span class="chat-time">${formatTime(lastMessage.timestamp)}</span>` : ''}
                ${unreadCount > 0 ? `<span class="unread-badge">${unreadCount}</span>` : ''}
            </div>
        `;
        
        container.appendChild(div);
    });
}

function openChat(chatId) {
    const chat = chats.find(c => c.id === chatId);
    if (!chat) return;
    
    currentChat = chat;
    
    // Mark messages as read
    chat.messages?.forEach(m => {
        if (m.sender !== currentUser.username) m.read = true;
    });
    saveChats();
    
    document.getElementById('emptyState').classList.add('hidden');
    document.getElementById('chatView').classList.remove('hidden');
    document.getElementById('chatName').textContent = chat.name;
    document.getElementById('chatAvatar').textContent = chat.name[0].toUpperCase();
    
    // Update status
    let statusText = '';
    if (chat.type === 'private') {
        const isOnline = onlineUsers.includes(chat.participants[0]);
        statusText = isOnline ? 'В сети' : 'Не в сети';
    } else if (chat.type === 'group') {
        statusText = `${chat.participants.length} участников`;
    } else if (chat.type === 'channel') {
        statusText = `${chat.participants.length} подписчиков`;
    }
    document.getElementById('chatStatus').textContent = statusText;
    
    // Show/hide call button
    document.getElementById('callBtn').style.display = chat.type !== 'channel' ? 'flex' : 'none';
    
    renderMessages();
    renderChatsList();
}

function renderMessages() {
    const container = document.getElementById('messagesContainer');
    container.innerHTML = '';
    
    if (!currentChat.messages || currentChat.messages.length === 0) {
        container.innerHTML = '<p style="text-align: center; color: var(--text-muted);">Нет сообщений</p>';
        return;
    }
    
    currentChat.messages.forEach(message => {
        const div = createMessageElement(message);
        container.appendChild(div);
    });
    
    container.scrollTop = container.scrollHeight;
}

function createMessageElement(message) {
    const div = document.createElement('div');
    const isOwn = message.sender === currentUser.username;
    div.className = 'message' + (isOwn ? ' own' : '');
    div.dataset.messageId = message.id;
    
    let messageContent = `
        <div class="message-avatar">${message.sender[0].toUpperCase()}</div>
        <div class="message-content">
            ${!isOwn ? `<div class="message-header">
                <span class="message-sender">${message.sender}</span>
                <span class="message-time">${formatTime(message.timestamp)}</span>
            </div>` : ''}
            <div class="message-bubble">
                ${message.text ? `<div class="message-text">${escapeHtml(message.text)}</div>` : ''}
                ${message.file ? renderFileAttachment(message.file) : ''}
                ${message.edited ? '<span style="font-size: 11px; color: var(--text-muted); margin-top: 4px; display: block;">изменено</span>' : ''}
            </div>
            ${renderMessageReactions(message)}
            ${renderMessageActions(message, isOwn)}
        </div>
    `;
    
    div.innerHTML = messageContent;
    return div;
}

function renderFileAttachment(file) {
    if (file.type.startsWith('image/')) {
        return `<div class="media-message"><img src="${file.data}" alt="${file.name}" onclick="viewMedia('${file.data}')"></div>`;
    } else if (file.type.startsWith('video/')) {
        return `<div class="media-message"><video src="${file.data}" controls></video></div>`;
    } else {
        const size = file.size ? `${(file.size / 1024).toFixed(1)} KB` : '';
        return `
            <div class="file-message">
                <div class="file-icon">📄</div>
                <div class="file-info">
                    <h5>${file.name}</h5>
                    <p>${size}</p>
                </div>
            </div>
        `;
    }
}

function renderMessageReactions(message) {
    if (!message.reactions || message.reactions.length === 0) return '';
    
    const reactionsMap = {};
    message.reactions.forEach(r => {
        reactionsMap[r.emoji] = reactionsMap[r.emoji] || [];
        reactionsMap[r.emoji].push(r.user);
    });
    
    let html = '<div class="message-reactions">';
    Object.entries(reactionsMap).forEach(([emoji, users]) => {
        html += `
            <div class="reaction" onclick="toggleReaction('${message.id}', '${emoji}')">
                <span>${emoji}</span>
                <span class="reaction-count">${users.length}</span>
            </div>
        `;
    });
    html += '</div>';
    
    return html;
}

function renderMessageActions(message, isOwn) {
    const canEdit = isOwn || (currentChat.admins && currentChat.admins.includes(currentUser.username));
    const canDelete = canEdit;
    
    let html = '<div class="message-actions">';
    
    html += `<button class="message-action-btn" onclick="addReaction('${message.id}')">👍</button>`;
    
    if (canEdit && message.text) {
        html += `<button class="message-action-btn" onclick="editMessage('${message.id}')">✏️</button>`;
    }
    
    if (canDelete) {
        html += `<button class="message-action-btn" onclick="deleteMessage('${message.id}')">🗑️</button>`;
    }
    
    html += '</div>';
    
    return html;
}

function sendMessage() {
    const input = document.getElementById('messageInput');
    const text = input.value.trim();
    
    if (!text || !currentChat) return;
    
    const message = {
        id: generateId(),
        sender: currentUser.username,
        text: text,
        timestamp: Date.now(),
        reactions: [],
        read: false
    };
    
    currentChat.messages = currentChat.messages || [];
    currentChat.messages.push(message);
    saveChats();
    
    // Send to other participants
    if (currentChat.type === 'private') {
        const recipient = currentChat.participants[0];
        sendEncryptedMessage(recipient, message);
    } else {
        broadcastToGroup(currentChat.id, message);
    }
    
    input.value = '';
    renderMessages();
    renderChatsList();
}

async function sendEncryptedMessage(recipient, message) {
    const users = JSON.parse(localStorage.getItem('users') || '{}');
    const recipientData = users[recipient];
    
    if (!recipientData || !ws) return;
    
    const encrypted = await encryptMessage(message.text, recipientData.publicKey);
    
    ws.send(JSON.stringify({
        type: 'message',
        to: recipient,
        from: currentUser.username,
        message: {
            ...message,
            text: encrypted,
            encrypted: true
        },
        chatId: currentChat.id
    }));
}

function broadcastToGroup(chatId, message) {
    if (!ws) return;
    
    const chat = chats.find(c => c.id === chatId);
    if (!chat) return;
    
    ws.send(JSON.stringify({
        type: 'broadcast',
        recipients: chat.participants,
        from: currentUser.username,
        chatId: chatId,
        message: message
    }));
}

async function receiveMessage(data) {
    // Handle service messages (reaction, edit, delete) for private chats
    if (data.message && data.message.type === 'reaction') {
        const chat = chats.find(c => c.id === data.chatId);
        if (!chat) return;
        const msg = chat.messages?.find(m => m.id === data.message.messageId);
        if (msg) {
            msg.reactions = msg.reactions || [];
            const idx = msg.reactions.findIndex(r => r.user === data.message.user && r.emoji === data.message.emoji);
            if (idx !== -1) {
                msg.reactions.splice(idx, 1);
            } else {
                msg.reactions.push({ emoji: data.message.emoji, user: data.message.user });
            }
            saveChats();
            if (currentChat?.id === chat.id) renderMessages();
        }
        return;
    }

    if (data.message && data.message.type === 'edit') {
        const chat = chats.find(c => c.id === data.chatId);
        if (!chat) return;
        const msg = chat.messages?.find(m => m.id === data.message.messageId);
        if (msg) {
            msg.text = data.message.newText;
            msg.edited = true;
            saveChats();
            if (currentChat?.id === chat.id) renderMessages();
        }
        return;
    }

    if (data.message && data.message.type === 'delete') {
        const chat = chats.find(c => c.id === data.chatId);
        if (!chat) return;
        const idx = chat.messages?.findIndex(m => m.id === data.message.messageId);
        if (idx !== -1) {
            chat.messages.splice(idx, 1);
            saveChats();
            if (currentChat?.id === chat.id) renderMessages();
        }
        return;
    }

    let messageText = data.message.text;
    
    // Decrypt if encrypted
    if (data.message.encrypted && currentUser.privateKey) {
        messageText = await decryptMessage(messageText, currentUser.privateKey);
    }
    
    const message = {
        ...data.message,
        text: messageText,
        encrypted: false
    };
    
    // Find or create chat
    let chat = chats.find(c => c.id === data.chatId);
    
    if (!chat) {
        chat = {
            id: data.chatId || generateId(),
            name: data.from,
            type: 'private',
            participants: [data.from],
            messages: [],
            createdAt: Date.now()
        };
        chats.push(chat);
    }
    
    chat.messages = chat.messages || [];
    chat.messages.push(message);
    saveChats();
    
    if (currentChat?.id === chat.id) {
        renderMessages();
    }
    
    renderChatsList();
    
    // Show notification if not in focus
    if (document.hidden) {
        showNotification(`${data.from}: ${messageText}`);
    }
}

function receiveBroadcastMessage(data) {
    const chat = chats.find(c => c.id === data.chatId);
    if (!chat) return;

    // Handle service messages (reaction, edit, delete)
    if (data.message && data.message.type === 'reaction') {
        const msg = chat.messages?.find(m => m.id === data.message.messageId);
        if (msg) {
            msg.reactions = msg.reactions || [];
            const idx = msg.reactions.findIndex(r => r.user === data.message.user && r.emoji === data.message.emoji);
            if (idx !== -1) {
                msg.reactions.splice(idx, 1);
            } else {
                msg.reactions.push({ emoji: data.message.emoji, user: data.message.user });
            }
            saveChats();
            if (currentChat?.id === chat.id) renderMessages();
        }
        return;
    }

    if (data.message && data.message.type === 'edit') {
        const msg = chat.messages?.find(m => m.id === data.message.messageId);
        if (msg) {
            msg.text = data.message.newText;
            msg.edited = true;
            saveChats();
            if (currentChat?.id === chat.id) renderMessages();
        }
        return;
    }

    if (data.message && data.message.type === 'delete') {
        const idx = chat.messages?.findIndex(m => m.id === data.message.messageId);
        if (idx !== -1) {
            chat.messages.splice(idx, 1);
            saveChats();
            if (currentChat?.id === chat.id) renderMessages();
        }
        return;
    }

    // Ignore regular messages sent by current user (already added locally)
    if (data.from === currentUser.username) return;

    chat.messages = chat.messages || [];
    chat.messages.push(data.message);
    saveChats();
    
    if (currentChat?.id === chat.id) {
        renderMessages();
    }
    
    renderChatsList();
}

function handleMessageKeyPress(event) {
    if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        sendMessage();
    }
}

function sendServiceMessage(payload) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (currentChat.type === 'private') {
        const recipient = currentChat.participants[0];
        ws.send(JSON.stringify({
            type: 'message',
            to: recipient,
            from: currentUser.username,
            chatId: currentChat.id,
            message: payload
        }));
    } else {
        broadcastToGroup(currentChat.id, payload);
    }
}

function editMessage(messageId) {
    const message = currentChat.messages.find(m => m.id === messageId);
    if (!message) return;
    
    const newText = prompt('Редактировать сообщение:', message.text);
    if (newText !== null && newText.trim()) {
        message.text = newText.trim();
        message.edited = true;
        saveChats();
        renderMessages();
        
        sendServiceMessage({
            type: 'edit',
            messageId: messageId,
            newText: newText.trim()
        });
    }
}

function deleteMessage(messageId) {
    if (!confirm('Удалить сообщение?')) return;
    
    const index = currentChat.messages.findIndex(m => m.id === messageId);
    if (index !== -1) {
        currentChat.messages.splice(index, 1);
        saveChats();
        renderMessages();
        
        sendServiceMessage({
            type: 'delete',
            messageId: messageId
        });
    }
}

function addReaction(messageId) {
    const emoji = prompt('Введите эмодзи реакцию:', '👍');
    if (!emoji) return;
    
    toggleReaction(messageId, emoji);
}

function toggleReaction(messageId, emoji) {
    const message = currentChat.messages.find(m => m.id === messageId);
    if (!message) return;
    
    message.reactions = message.reactions || [];
    const existingIndex = message.reactions.findIndex(r => r.user === currentUser.username && r.emoji === emoji);
    
    if (existingIndex !== -1) {
        message.reactions.splice(existingIndex, 1);
    } else {
        message.reactions.push({
            emoji: emoji,
            user: currentUser.username
        });
    }
    
    saveChats();
    renderMessages();

    sendServiceMessage({
        type: 'reaction',
        messageId: messageId,
        emoji: emoji,
        user: currentUser.username
    });
}

// ============ FILE ATTACHMENTS ============

function attachFile() {
    document.getElementById('fileInput').click();
}

function attachImage() {
    document.getElementById('imageInput').click();
}

function attachVideo() {
    document.getElementById('videoInput').click();
}

function attachSticker() {
    document.getElementById('stickerInput').click();
}

function handleFileSelect(event) {
    handleFileAttachment(event.target.files[0]);
}

function handleImageSelect(event) {
    handleFileAttachment(event.target.files[0]);
}

function handleVideoSelect(event) {
    handleFileAttachment(event.target.files[0]);
}

function handleStickerSelect(event) {
    handleFileAttachment(event.target.files[0]);
}

function handleFileAttachment(file) {
    if (!file || !currentChat) return;
    
    const reader = new FileReader();
    reader.onload = (e) => {
        const message = {
            id: generateId(),
            sender: currentUser.username,
            timestamp: Date.now(),
            file: {
                name: file.name,
                type: file.type,
                size: file.size,
                data: e.target.result
            },
            reactions: [],
            read: false
        };
        
        currentChat.messages = currentChat.messages || [];
        currentChat.messages.push(message);
        saveChats();
        
        if (currentChat.type === 'private') {
            const recipient = currentChat.participants[0];
            sendEncryptedMessage(recipient, message);
        } else {
            broadcastToGroup(currentChat.id, message);
        }
        
        renderMessages();
        renderChatsList();
    };
    
    reader.readAsDataURL(file);
}

function viewMedia(src) {
    const modal = createModal('Просмотр медиа', `
        <img src="${src}" style="max-width: 100%; border-radius: 12px;">
    `);
}

// ============ MODALS ============

function openNewChatModal() {
    createModal('Новый чат', `
        <div class="form-group">
            <label>Поиск пользователя по логину</label>
            <div style="display: flex; gap: 8px;">
                <input type="text" id="userSearchInput" placeholder="Введите логин пользователя..." style="flex: 1;" onkeypress="if(event.key==='Enter') searchUserInModal()">
                <button class="btn" onclick="searchUserInModal()" style="width: auto; padding: 12px 20px;">🔎 Найти</button>
            </div>
        </div>
        <div id="searchResult" style="margin-top: 16px;"></div>
    `);
    
    // Focus on input
    setTimeout(() => {
        document.getElementById('userSearchInput').focus();
    }, 100);
}

function searchUserInModal() {
    const searchInput = document.getElementById('userSearchInput');
    const query = searchInput.value.trim();
    const resultDiv = document.getElementById('searchResult');
    
    if (!query) {
        resultDiv.innerHTML = '<p style="color: var(--warning); text-align: center;">⚠️ Введите логин для поиска</p>';
        return;
    }
    
    console.log('Поиск в модальном окне:', query);
    
    // Search in usernames database
    const foundUsername = searchUsernameInDB(query);
    
    if (foundUsername) {
        console.log('Найден пользователь:', foundUsername);
        
        // Check if trying to chat with yourself
        if (foundUsername === currentUser.username) {
            resultDiv.innerHTML = '<p style="color: var(--danger); text-align: center;">❌ Вы не можете создать чат с самим собой!</p>';
            return;
        }
        
        // Show found user
        resultDiv.innerHTML = `
            <div class="member-item" style="background: var(--glass-bg); padding: 14px; border-radius: 12px; border: 1px solid var(--glass-border);">
                <div class="member-info">
                    <div class="avatar" style="width: 40px; height: 40px; font-size: 16px;">${foundUsername[0].toUpperCase()}</div>
                    <div>
                        <div style="font-weight: 600;">${foundUsername}</div>
                        <div style="font-size: 12px; color: var(--text-muted);">Пользователь найден ✅</div>
                    </div>
                </div>
                <button class="btn" onclick="startPrivateChatFromSearch('${foundUsername}')" style="width: auto; padding: 10px 20px;">
                    💬 Начать чат
                </button>
            </div>
        `;
    } else {
        console.log('Пользователь не найден:', query);
        const db = JSON.parse(localStorage.getItem('usernames_db') || '[]');
        console.log('Доступные логины:', db);
        
        resultDiv.innerHTML = `
            <div style="text-align: center; padding: 20px;">
                <p style="color: var(--danger); font-size: 18px; margin-bottom: 8px;">❌ Пользователь не найден</p>
                <p style="color: var(--text-muted); font-size: 14px;">
                    Пользователь "${query}" не зарегистрирован в системе.<br>
                    Проверьте правильность написания логина.
                </p>
            </div>
        `;
    }
}

function startPrivateChatFromSearch(username) {
    closeModal();
    
    // Check if chat already exists (including hidden)
    let chat = chats.find(c => c.type === 'private' && c.participants.includes(username));
    
    if (chat) {
        // If chat exists but is hidden, unhide it
        if (chat.hidden) {
            chat.hidden = false;
            saveChats();
        }
    } else {
        // Create new chat
        chat = {
            id: generateId(),
            name: username,
            type: 'private',
            participants: [username],
            messages: [],
            createdAt: Date.now(),
            hidden: false
        };
        chats.unshift(chat);
        saveChats();
    }
    
    openChat(chat.id);
    renderChatsList();
}

function openCreateGroupModal() {
    createModal('Создать группу', `
        <div class="form-group">
            <label>Название группы</label>
            <input type="text" id="groupName" placeholder="Введите название...">
        </div>
        <div class="form-group">
            <label>Добавить участников</label>
            <div id="groupMembersSelect"></div>
        </div>
        <button class="btn" onclick="createGroup()">Создать группу</button>
    `);
    
    renderMembersSelect('groupMembersSelect');
}

function openCreateChannelModal() {
    createModal('Создать канал', `
        <div class="form-group">
            <label>Название канала</label>
            <input type="text" id="channelName" placeholder="Введите название...">
        </div>
        <div class="form-group">
            <label>Добавить подписчиков</label>
            <div id="channelMembersSelect"></div>
        </div>
        <button class="btn" onclick="createChannel()">Создать канал</button>
    `);
    
    renderMembersSelect('channelMembersSelect');
}

function renderMembersSelect(containerId) {
    const users = JSON.parse(localStorage.getItem('users') || '{}');
    const usersList = Object.keys(users).filter(u => u !== currentUser.username);
    
    const container = document.getElementById(containerId);
    let html = '';
    
    usersList.forEach(username => {
        html += `
            <div class="member-item">
                <div class="member-info">
                    <div class="avatar" style="width: 32px; height: 32px; font-size: 13px;">${username[0].toUpperCase()}</div>
                    <span>${username}</span>
                </div>
                <input type="checkbox" value="${username}" class="member-checkbox">
            </div>
        `;
    });
    
    container.innerHTML = html || '<p style="color: var(--text-muted);">Нет пользователей</p>';
}

function createGroup() {
    const name = document.getElementById('groupName').value.trim();
    const checkboxes = document.querySelectorAll('.member-checkbox:checked');
    const participants = Array.from(checkboxes).map(cb => cb.value);
    
    if (!name) {
        alert('Введите название группы');
        return;
    }
    
    const group = {
        id: generateId(),
        name: name,
        type: 'group',
        participants: participants,
        admins: [currentUser.username],
        messages: [],
        createdAt: Date.now()
    };
    
    chats.push(group);
    saveChats();
    renderChatsList();
    closeModal();
    
    alert('Группа создана!');
}

function createChannel() {
    const name = document.getElementById('channelName').value.trim();
    const checkboxes = document.querySelectorAll('.member-checkbox:checked');
    const participants = Array.from(checkboxes).map(cb => cb.value);
    
    if (!name) {
        alert('Введите название канала');
        return;
    }
    
    const channel = {
        id: generateId(),
        name: name,
        type: 'channel',
        participants: participants,
        admins: [currentUser.username],
        messages: [],
        createdAt: Date.now()
    };
    
    chats.push(channel);
    saveChats();
    renderChatsList();
    closeModal();
    
    alert('Канал создан!');
}

function openChatSettings() {
    if (!currentChat) return;
    
    const isAdmin = currentChat.admins?.includes(currentUser.username);
    const isOwner = currentChat.createdBy === currentUser.username || currentChat.admins?.[0] === currentUser.username;
    
    let html = `
        <div class="form-group">
            <label>Название ${currentChat.type === 'group' ? 'группы' : currentChat.type === 'channel' ? 'канала' : 'чата'}</label>
            <input type="text" id="chatNameEdit" value="${currentChat.name}" ${!isAdmin ? 'disabled' : ''}>
        </div>
    `;
    
    if (currentChat.type !== 'private') {
        html += `
            <div class="form-group">
                <label>Участники</label>
                <div id="chatMembers" class="members-list"></div>
            </div>
        `;
        
        if (isAdmin) {
            html += `
                <button class="btn btn-secondary" onclick="addMembersToChat()">➕ Добавить участников</button>
            `;
        }
        
        html += `
            <button class="btn btn-secondary" onclick="clearChatHistory()">🗑️ Очистить историю</button>
        `;
        
        if (currentChat.type === 'group') {
            html += `
                <button class="btn btn-secondary" onclick="leaveGroup()">👋 Покинуть группу</button>
            `;
        }
        
        if (isOwner) {
            html += `
                <button class="btn" style="background: var(--danger);" onclick="deleteChat()">❌ Удалить ${currentChat.type === 'group' ? 'группу' : 'канал'}</button>
            `;
        }
        
        html += `
            <button class="btn" onclick="saveChatSettings()">💾 Сохранить</button>
        `;
    } else {
        html += `
            <button class="btn btn-secondary" onclick="clearChatHistory()">🗑️ Очистить переписку</button>
            <button class="btn btn-secondary" onclick="blockUser()">🚫 Блокировать</button>
        `;
    }
    
    createModal('Настройки чата', html);
    
    if (currentChat.type !== 'private') {
        renderChatMembers();
    }
}

function renderChatMembers() {
    const container = document.getElementById('chatMembers');
    if (!container) return;
    
    const isAdmin = currentChat.admins?.includes(currentUser.username);
    
    let html = '';
    currentChat.participants.forEach(member => {
        const isMemberAdmin = currentChat.admins?.includes(member);
        const isSelf = member === currentUser.username;
        
        html += `
            <div class="member-item">
                <div class="member-info">
                    <div class="avatar" style="width: 32px; height: 32px; font-size: 13px;">${member[0].toUpperCase()}</div>
                    <span>${member} ${isMemberAdmin ? '👑' : ''}</span>
                </div>
                ${!isSelf && isAdmin ? `
                    <div class="member-actions">
                        ${!isMemberAdmin ? `<button class="icon-btn tooltip" onclick="makeAdmin('${member}')">👑<span class="tooltiptext">Назначить админом</span></button>` : ''}
                        ${isMemberAdmin ? `<button class="icon-btn tooltip" onclick="removeAdmin('${member}')">👤<span class="tooltiptext">Снять админа</span></button>` : ''}
                        <button class="icon-btn tooltip" onclick="removeMember('${member}')">❌<span class="tooltiptext">Удалить</span></button>
                    </div>
                ` : ''}
            </div>
        `;
    });
    
    container.innerHTML = html;
}

function saveChatSettings() {
    const newName = document.getElementById('chatNameEdit')?.value.trim();
    
    if (newName && newName !== currentChat.name) {
        currentChat.name = newName;
        saveChats();
        document.getElementById('chatName').textContent = newName;
        renderChatsList();
    }
    
    closeModal();
    alert('Настройки сохранены!');
}

function addMembersToChat() {
    const users = JSON.parse(localStorage.getItem('users') || '{}');
    const availableUsers = Object.keys(users).filter(u => 
        u !== currentUser.username && !currentChat.participants.includes(u)
    );
    
    if (availableUsers.length === 0) {
        alert('Нет доступных пользователей');
        return;
    }
    
    let html = '<div class="members-list">';
    availableUsers.forEach(username => {
        html += `
            <div class="member-item">
                <div class="member-info">
                    <div class="avatar" style="width: 32px; height: 32px;">${username[0].toUpperCase()}</div>
                    <span>${username}</span>
                </div>
                <input type="checkbox" value="${username}" class="add-member-checkbox">
            </div>
        `;
    });
    html += '</div><button class="btn" onclick="confirmAddMembers()">Добавить</button>';
    
    createModal('Добавить участников', html);
}

function confirmAddMembers() {
    const checkboxes = document.querySelectorAll('.add-member-checkbox:checked');
    const newMembers = Array.from(checkboxes).map(cb => cb.value);
    
    if (newMembers.length > 0) {
        currentChat.participants.push(...newMembers);
        saveChats();
        renderChatMembers();
        alert(`Добавлено участников: ${newMembers.length}`);
    }
    
    closeModal();
}

function removeMember(username) {
    if (!confirm(`Удалить ${username} из чата?`)) return;
    
    const index = currentChat.participants.indexOf(username);
    if (index !== -1) {
        currentChat.participants.splice(index, 1);
        saveChats();
        renderChatMembers();
    }
}

function makeAdmin(username) {
    currentChat.admins = currentChat.admins || [];
    if (!currentChat.admins.includes(username)) {
        currentChat.admins.push(username);
        saveChats();
        renderChatMembers();
    }
}

function removeAdmin(username) {
    const index = currentChat.admins?.indexOf(username);
    if (index !== -1) {
        currentChat.admins.splice(index, 1);
        saveChats();
        renderChatMembers();
    }
}

function clearChatHistory() {
    if (!confirm('Очистить всю историю сообщений?')) return;
    
    currentChat.messages = [];
    saveChats();
    renderMessages();
}

function leaveGroup() {
    if (!confirm('Вы уверены, что хотите покинуть группу?')) return;
    
    currentChat.hidden = true;
    saveChats();
    
    document.getElementById('emptyState').classList.remove('hidden');
    document.getElementById('chatView').classList.add('hidden');
    currentChat = null;
    renderChatsList();
    closeModal();
}

function deleteChat() {
    if (!confirm('Удалить этот чат? Это действие нельзя отменить!')) return;
    
    const index = chats.findIndex(c => c.id === currentChat.id);
    if (index !== -1) {
        chats.splice(index, 1);
        saveChats();
        
        document.getElementById('emptyState').classList.remove('hidden');
        document.getElementById('chatView').classList.add('hidden');
        currentChat = null;
        renderChatsList();
        closeModal();
    }
}

function blockUser() {
    if (!confirm('Заблокировать этого пользователя?')) return;
    
    const blockedUsers = JSON.parse(localStorage.getItem(`blocked_${currentUser.username}`) || '[]');
    blockedUsers.push(currentChat.participants[0]);
    localStorage.setItem(`blocked_${currentUser.username}`, JSON.stringify(blockedUsers));
    
    alert('Пользователь заблокирован');
    closeModal();
}

// ============ WEBRTC CALLS ============

function startCall() {
    if (!currentChat) return;
    
    inCall = true;
    document.getElementById('callContainer').classList.remove('hidden');
    document.getElementById('callTitle').textContent = `Звонок: ${currentChat.name}`;
    document.getElementById('callStatus').textContent = 'Подключение...';
    
    initializeCall();
}

async function initializeCall() {
    try {
        localStream = await navigator.mediaDevices.getUserMedia({ 
            audio: true, 
            video: false 
        });
        
        // Add local audio
        const localParticipant = document.createElement('div');
        localParticipant.className = 'participant-video';
        localParticipant.innerHTML = `
            <div class="avatar" style="width: 80px; height: 80px; font-size: 32px;">${currentUser.username[0].toUpperCase()}</div>
            <div class="participant-name">${currentUser.username} (Вы)</div>
        `;
        document.getElementById('participantsGrid').appendChild(localParticipant);
        
        document.getElementById('callStatus').textContent = 'В звонке';
        
        // Initialize peer connections for group call
        if (currentChat.type === 'group') {
            currentChat.participants.forEach(participant => {
                if (participant !== currentUser.username) {
                    createPeerConnection(participant);
                }
            });
        } else if (currentChat.type === 'private') {
            createPeerConnection(currentChat.participants[0]);
        }
        
    } catch (error) {
        console.error('Error accessing media devices:', error);
        alert('Не удалось получить доступ к микрофону');
        endCall();
    }
}

function createPeerConnection(userId) {
    const config = {
        iceServers: [
            { urls: 'stun:stun.l.google.com:19302' }
        ]
    };
    
    const pc = new RTCPeerConnection(config);
    peerConnections.set(userId, pc);
    
    // Add local stream
    localStream.getTracks().forEach(track => {
        pc.addTrack(track, localStream);
    });
    
    // Handle remote stream
    pc.ontrack = (event) => {
        const remoteStream = event.streams[0];
        addRemoteParticipant(userId, remoteStream);
    };
    
    // Handle ICE candidates
    pc.onicecandidate = (event) => {
        if (event.candidate && ws) {
            ws.send(JSON.stringify({
                type: 'signal',
                to: userId,
                candidate: event.candidate
            }));
        }
    };
    
    // Create and send offer
    pc.createOffer().then(offer => {
        return pc.setLocalDescription(offer);
    }).then(() => {
        if (ws) {
            ws.send(JSON.stringify({
                type: 'signal',
                to: userId,
                offer: pc.localDescription
            }));
        }
    });
}

function addRemoteParticipant(userId, stream) {
    const participant = document.createElement('div');
    participant.className = 'participant-video';
    participant.dataset.userId = userId;
    
    const audio = document.createElement('audio');
    audio.srcObject = stream;
    audio.autoplay = true;
    
    participant.innerHTML = `
        <div class="avatar" style="width: 80px; height: 80px; font-size: 32px;">${userId[0].toUpperCase()}</div>
        <div class="participant-name">${userId}</div>
    `;
    
    participant.appendChild(audio);
    document.getElementById('participantsGrid').appendChild(participant);
}

function handleSignal(data) {
    const pc = peerConnections.get(data.from);
    
    if (!pc && inCall) {
        createPeerConnection(data.from);
        return;
    }
    
    if (data.offer) {
        pc.setRemoteDescription(new RTCSessionDescription(data.offer))
            .then(() => pc.createAnswer())
            .then(answer => pc.setLocalDescription(answer))
            .then(() => {
                if (ws) {
                    ws.send(JSON.stringify({
                        type: 'signal',
                        to: data.from,
                        answer: pc.localDescription
                    }));
                }
            });
    } else if (data.answer) {
        pc.setRemoteDescription(new RTCSessionDescription(data.answer));
    } else if (data.candidate) {
        pc.addIceCandidate(new RTCIceCandidate(data.candidate));
    }
}

function toggleMic() {
    if (!localStream) return;
    
    const audioTrack = localStream.getAudioTracks()[0];
    if (audioTrack) {
        audioTrack.enabled = !audioTrack.enabled;
        const btn = document.getElementById('micBtn');
        btn.classList.toggle('muted');
    }
}

function endCall() {
    // Stop all tracks
    if (localStream) {
        localStream.getTracks().forEach(track => track.stop());
        localStream = null;
    }
    
    // Close all peer connections
    peerConnections.forEach(pc => pc.close());
    peerConnections.clear();
    
    // Reset UI
    document.getElementById('callContainer').classList.add('hidden');
    document.getElementById('participantsGrid').innerHTML = '';
    document.getElementById('micBtn').classList.remove('muted');
    inCall = false;
}

// ============ UTILITIES ============

function createModal(title, content) {
    const modalHtml = `
        <div class="modal" id="mainModal">
            <div class="modal-content">
                <div class="modal-header">
                    <h2>${title}</h2>
                    <button class="close-btn" onclick="closeModal()">×</button>
                </div>
                ${content}
            </div>
        </div>
    `;
    
    document.getElementById('modalContainer').innerHTML = modalHtml;
}

function closeModal() {
    document.getElementById('modalContainer').innerHTML = '';
}

function generateId() {
    return Date.now().toString(36) + Math.random().toString(36).substr(2);
}

function formatTime(timestamp) {
    const date = new Date(timestamp);
    const now = new Date();
    const diffMs = now - date;
    const diffMins = Math.floor(diffMs / 60000);
    
    if (diffMins < 1) return 'только что';
    if (diffMins < 60) return `${diffMins} мин назад`;
    
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours} ч назад`;
    
    return date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function updateOnlineStatus() {
    // Update online indicators in chat list
    renderChatsList();
    
    if (currentChat?.type === 'private') {
        const isOnline = onlineUsers.includes(currentChat.participants[0]);
        document.getElementById('chatStatus').textContent = isOnline ? 'В сети' : 'Не в сети';
    }
}

function performSearch() {
    const searchInput = document.getElementById('searchInput');
    const query = searchInput.value.trim();
    
    // If empty, show all chats
    if (!query) {
        renderChatsList();
        return;
    }
    
    console.log('Поиск пользователя:', query);
    
    // Search in usernames database
    const foundUsername = searchUsernameInDB(query);
    
    if (foundUsername) {
        console.log('Найден логин в базе данных:', foundUsername);
        
        // Check if trying to chat with yourself
        if (foundUsername === currentUser.username) {
            alert('❌ Вы не можете создать чат с самим собой!');
            searchInput.value = '';
            return;
        }
        
        // Verify user still exists in users database
        const users = JSON.parse(localStorage.getItem('users') || '{}');
        if (!users[foundUsername]) {
            alert('❌ Ошибка: пользователь найден в базе логинов, но не найден в базе пользователей.');
            console.error('Несоответствие баз данных для:', foundUsername);
            return;
        }
        
        // Check if chat already exists (including hidden ones)
        const existingPrivateChat = chats.find(c => 
            c.type === 'private' && 
            c.participants.includes(foundUsername)
        );
        
        if (existingPrivateChat) {
            // If chat exists but is hidden, unhide it
            if (existingPrivateChat.hidden) {
                existingPrivateChat.hidden = false;
                saveChats();
                renderChatsList();
            }
            openChat(existingPrivateChat.id);
            searchInput.value = '';
            console.log('Открыт существующий чат с:', foundUsername);
            return;
        }
        
        // Create new chat with found user
        const newChat = {
            id: generateId(),
            name: foundUsername,
            type: 'private',
            participants: [foundUsername],
            messages: [],
            createdAt: Date.now(),
            hidden: false
        };
        
        chats.unshift(newChat);
        saveChats();
        renderChatsList();
        openChat(newChat.id);
        searchInput.value = '';
        
        console.log('Создан новый чат с:', foundUsername);
        alert(`✅ Чат с пользователем "${foundUsername}" создан!`);
    } else {
        console.log('Логин не найден в базе данных:', query);
        const db = JSON.parse(localStorage.getItem('usernames_db') || '[]');
        console.log('Доступные логины в базе:', db);
        alert(`❌ Пользователь "${query}" не найден.\n\nПроверьте правильность написания логина.\nПользователь должен быть зарегистрирован в системе.`);
    }
}

// Keep old searchChats for compatibility
function searchChats(query) {
    performSearch();
}

function showNotification(message) {
    if ('Notification' in window && Notification.permission === 'granted') {
        new Notification('P2P Мессенджер', {
            body: message,
            icon: '/icon-192.png'
        });
    }
}

// Request notification permission
if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission();
}

// ============ THEMES ============

function loadTheme() {
    const savedTheme = localStorage.getItem('app_theme') || 'theme-purple';
    document.body.className = savedTheme;
}

function setTheme(themeName) {
    document.body.className = themeName;
    localStorage.setItem('app_theme', themeName);
}

function openAppSettings() {
    const currentTheme = localStorage.getItem('app_theme') || 'theme-purple';
    
    const themes = [
        { id: 'theme-purple', name: 'Purple Dreams', emoji: '💜' },
        { id: 'theme-ocean', name: 'Ocean Blue', emoji: '🌊' },
        { id: 'theme-sunset', name: 'Sunset', emoji: '🌅' },
        { id: 'theme-forest', name: 'Forest Green', emoji: '🌲' },
        { id: 'theme-night', name: 'Night Sky', emoji: '🌙' },
        { id: 'theme-pink', name: 'Pink Passion', emoji: '💗' },
        { id: 'theme-mint', name: 'Mint Fresh', emoji: '🍃' },
        { id: 'theme-dark', name: 'Dark Mode', emoji: '🌑' }
    ];
    
    let themesHtml = '<div class="theme-selector">';
    themes.forEach(theme => {
        themesHtml += `
            <div class="theme-option ${theme.id} ${currentTheme === theme.id ? 'active' : ''}" 
                 onclick="selectTheme('${theme.id}')">
                <div class="theme-preview"></div>
                <div class="theme-name">${theme.emoji} ${theme.name}</div>
            </div>
        `;
    });
    themesHtml += '</div>';
    
    createModal('⚙️ Настройки', `
        <h3 style="margin-bottom: 16px;">Выберите тему</h3>
        ${themesHtml}
        
        <hr style="margin: 30px 0; border: none; border-top: 1px solid var(--glass-border);">
        
        <h3 style="margin-bottom: 16px;">👤 Управление аккаунтом</h3>
        <div style="display: flex; flex-direction: column; gap: 10px;">
            <button class="btn btn-secondary" onclick="openChangeUsernameModal()">
                ✏️ Изменить логин
            </button>
            <button class="btn btn-secondary" onclick="openChangePasswordModal()">
                🔑 Изменить пароль
            </button>
            <button class="btn" onclick="openDeleteAccountModal()" style="background: var(--danger);">
                🗑️ Удалить аккаунт
            </button>
        </div>
        
        <p style="margin-top: 20px; color: var(--text-muted); font-size: 13px; text-align: center;">
            Текущий логин: <strong>${currentUser.username}</strong>
        </p>
    `);
}

function openChangeUsernameModal() {
    closeModal();
    createModal('✏️ Изменить логин', `
        <div class="form-group">
            <label>Текущий логин</label>
            <input type="text" value="${currentUser.username}" disabled style="opacity: 0.6;">
        </div>
        <div class="form-group">
            <label>Новый логин</label>
            <input type="text" id="newUsername" placeholder="Введите новый логин...">
        </div>
        <div class="form-group">
            <label>Подтвердите пароль</label>
            <input type="password" id="confirmPasswordForUsername" placeholder="Введите текущий пароль...">
        </div>
        <button class="btn" onclick="changeUsername()">✅ Изменить логин</button>
        <button class="btn btn-secondary" onclick="openAppSettings()">❌ Отмена</button>
    `);
}

function changeUsername() {
    const newUsername = document.getElementById('newUsername').value.trim();
    const password = document.getElementById('confirmPasswordForUsername').value;
    
    if (!newUsername || !password) {
        alert('⚠️ Заполните все поля');
        return;
    }
    
    // Check if new username is different
    if (newUsername === currentUser.username) {
        alert('⚠️ Новый логин совпадает с текущим');
        return;
    }
    
    // Verify password
    const users = JSON.parse(localStorage.getItem('users') || '{}');
    if (users[currentUser.username].password !== hashPassword(password)) {
        alert('❌ Неверный пароль');
        return;
    }
    
    // Check if new username already exists
    if (users[newUsername]) {
        alert('❌ Этот логин уже занят');
        return;
    }
    
    // Update username in users database
    const userData = users[currentUser.username];
    delete users[currentUser.username];
    users[newUsername] = userData;
    localStorage.setItem('users', JSON.stringify(users));
    
    // Update username in search database
    const db = JSON.parse(localStorage.getItem('usernames_db') || '[]');
    const index = db.indexOf(currentUser.username);
    if (index !== -1) {
        db[index] = newUsername;
    } else {
        db.push(newUsername);
    }
    localStorage.setItem('usernames_db', JSON.stringify(db));
    
    // Update chats
    const allChatsKey = `chats_${currentUser.username}`;
    const oldChats = localStorage.getItem(allChatsKey);
    if (oldChats) {
        localStorage.setItem(`chats_${newUsername}`, oldChats);
        localStorage.removeItem(allChatsKey);
    }
    
    // Update current user
    currentUser.username = newUsername;
    localStorage.setItem('currentUser', JSON.stringify(currentUser));
    
    alert('✅ Логин успешно изменен!');
    closeModal();
    
    // Reload page to apply changes
    location.reload();
}

function openChangePasswordModal() {
    closeModal();
    createModal('🔑 Изменить пароль', `
        <div class="form-group">
            <label>Текущий пароль</label>
            <input type="password" id="currentPassword" placeholder="Введите текущий пароль...">
        </div>
        <div class="form-group">
            <label>Новый пароль</label>
            <input type="password" id="newPassword" placeholder="Введите новый пароль...">
        </div>
        <div class="form-group">
            <label>Повторите новый пароль</label>
            <input type="password" id="confirmNewPassword" placeholder="Повторите новый пароль...">
        </div>
        <button class="btn" onclick="changePassword()">✅ Изменить пароль</button>
        <button class="btn btn-secondary" onclick="openAppSettings()">❌ Отмена</button>
    `);
}

function changePassword() {
    const currentPassword = document.getElementById('currentPassword').value;
    const newPassword = document.getElementById('newPassword').value;
    const confirmPassword = document.getElementById('confirmNewPassword').value;
    
    if (!currentPassword || !newPassword || !confirmPassword) {
        alert('⚠️ Заполните все поля');
        return;
    }
    
    if (newPassword !== confirmPassword) {
        alert('❌ Новые пароли не совпадают');
        return;
    }
    
    if (newPassword.length < 4) {
        alert('⚠️ Пароль должен быть не менее 4 символов');
        return;
    }
    
    // Verify current password
    const users = JSON.parse(localStorage.getItem('users') || '{}');
    if (users[currentUser.username].password !== hashPassword(currentPassword)) {
        alert('❌ Неверный текущий пароль');
        return;
    }
    
    // Update password
    users[currentUser.username].password = hashPassword(newPassword);
    localStorage.setItem('users', JSON.stringify(users));
    
    // Update current user
    currentUser.password = hashPassword(newPassword);
    localStorage.setItem('currentUser', JSON.stringify(currentUser));
    
    alert('✅ Пароль успешно изменен!');
    closeModal();
    openAppSettings();
}

function openDeleteAccountModal() {
    closeModal();
    createModal('🗑️ Удалить аккаунт', `
        <div style="text-align: center; padding: 20px;">
            <p style="font-size: 48px; margin-bottom: 16px;">⚠️</p>
            <h3 style="color: var(--danger); margin-bottom: 16px;">ВНИМАНИЕ!</h3>
            <p style="margin-bottom: 20px; color: var(--text-muted);">
                Вы действительно хотите удалить свой аккаунт?<br>
                Все ваши данные, чаты и сообщения будут удалены навсегда.<br>
                <strong>Это действие необратимо!</strong>
            </p>
        </div>
        <div class="form-group">
            <label>Введите пароль для подтверждения</label>
            <input type="password" id="confirmPasswordForDelete" placeholder="Введите ваш пароль...">
        </div>
        <div class="form-group">
            <label>
                <input type="checkbox" id="confirmDelete" style="width: auto; margin-right: 8px;">
                Я понимаю, что это действие необратимо
            </label>
        </div>
        <button class="btn" onclick="deleteAccount()" style="background: var(--danger);">
            🗑️ Удалить аккаунт навсегда
        </button>
        <button class="btn btn-secondary" onclick="openAppSettings()">❌ Отмена</button>
    `);
}

function deleteAccount() {
    const password = document.getElementById('confirmPasswordForDelete').value;
    const confirmed = document.getElementById('confirmDelete').checked;
    
    if (!password) {
        alert('⚠️ Введите пароль');
        return;
    }
    
    if (!confirmed) {
        alert('⚠️ Подтвердите удаление аккаунта');
        return;
    }
    
    // Verify password
    const users = JSON.parse(localStorage.getItem('users') || '{}');
    if (users[currentUser.username].password !== hashPassword(password)) {
        alert('❌ Неверный пароль');
        return;
    }
    
    if (!confirm('⚠️ ПОСЛЕДНЕЕ ПРЕДУПРЕЖДЕНИЕ!\n\nВы ТОЧНО хотите удалить аккаунт?\nВсе данные будут потеряны навсегда!')) {
        return;
    }
    
    // Delete user from users database
    delete users[currentUser.username];
    localStorage.setItem('users', JSON.stringify(users));
    
    // Delete from search database
    const db = JSON.parse(localStorage.getItem('usernames_db') || '[]');
    const index = db.indexOf(currentUser.username);
    if (index !== -1) {
        db.splice(index, 1);
        localStorage.setItem('usernames_db', JSON.stringify(db));
    }
    
    // Delete all chats
    localStorage.removeItem(`chats_${currentUser.username}`);
    
    // Delete current user session
    localStorage.removeItem('currentUser');
    
    alert('✅ Аккаунт успешно удален');
    
    // Reload to login screen
    location.reload();
}

function selectTheme(themeId) {
    setTheme(themeId);
    
    // Update UI
    document.querySelectorAll('.theme-option').forEach(option => {
        option.classList.remove('active');
    });
    document.querySelector(`.theme-option.${themeId}`).classList.add('active');
}
