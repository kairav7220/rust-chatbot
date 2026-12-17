(() => {
    "use strict";

    const $ = (selector, root = document) => root.querySelector(selector);
    const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

    const ICONS = {
        spark: '<svg viewBox="0 0 24 24" fill="none"><path d="M12 2.5c.5 4.4 2.1 6 6.5 6.5-4.4.5-6 2.1-6.5 6.5-.5-4.4-2.1-6-6.5-6.5 4.4-.5 6-2.1 6.5-6.5Z" fill="currentColor"/></svg>',
        dots: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
        pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M9 4h6l-1 5 3 3H7l3-3-1-5ZM12 12v7"/></svg>',
        pinOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M9 4h6l-1 5 3 3H7l3-3-1-5ZM12 12v7M4 4l16 16"/></svg>',
        trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 7h16M9 7V4.5h6V7M6.5 7l.8 12.5h9.4L17.5 7M10 10.5v6M14 10.5v6"/></svg>',
        copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3"/></svg>',
        retry: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M20 11a8 8 0 1 1-2.3-5.7M20 4v5h-5"/></svg>',
        up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M7 10v10H4V10h3Zm0 0 4-7a2 2 0 0 1 2 2v3h5a2 2 0 0 1 2 2.4l-1.4 7A2 2 0 0 1 17 19H7"/></svg>',
        down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M7 14V4H4v10h3Zm0 0 4 7a2 2 0 0 0 2-2v-3h5a2 2 0 0 0 2-2.4l-1.4-7A2 2 0 0 0 17 5H7"/></svg>',
        check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4.5 4.5L19 7"/></svg>',
    };

    const SUGGESTIONS = [
        "Explain Rust ownership in simple terms",
        "Write a unit test for a Rust function",
        "What does the borrow checker actually do?",
    ];

    const state = {
        conversations: [],
        currentId: null,
        messages: [],
        streaming: false,
        controller: null,
        live: null,
        inlineError: null,
        popover: null,
        atBottom: true,
        pinned: new Set(),
        themePref: document.documentElement.dataset.themePref || "system",
    };

    function loadJson(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            return raw === null ? fallback : JSON.parse(raw);
        } catch (_) {
            return fallback;
        }
    }

    function saveJson(key, value) {
        try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
    }

    function loadTheme() {
        try { return localStorage.getItem("cody.theme") || "system"; } catch (_) { return "system"; }
    }

    function saveTheme(pref) {
        try { localStorage.setItem("cody.theme", pref); } catch (_) {}
    }

    let toastTimer;
    function toast(message) {
        const node = $("#toast");
        node.textContent = message;
        node.classList.add("show");
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => node.classList.remove("show"), 2400);
    }

    function flashCopied(button) {
        const original = button.innerHTML;
        button.classList.add("copied");
        button.innerHTML = ICONS.check + "<span>COPIED</span>";
        clearTimeout(button._copyTimer);
        button._copyTimer = setTimeout(() => {
            button.innerHTML = original;
            button.classList.remove("copied");
        }, 2000);
    }

    /* ---------- Theme ---------- */

    function resolvedTheme(pref) {
        if (pref !== "system") return pref;
        return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
    }

    function applyTheme(pref, persist = true) {
        state.themePref = pref;
        const resolved = resolvedTheme(pref);
        document.documentElement.dataset.theme = resolved;
        document.documentElement.dataset.themePref = pref;
        if (persist) saveTheme(pref);
        $$("[data-theme-option]").forEach((button) => {
            button.setAttribute("aria-pressed", String(button.dataset.themeOption === pref));
        });
        $("#themeToggle").setAttribute("aria-label", resolved === "dark" ? "Switch to light mode" : "Switch to dark mode");
    }

    /* ---------- Safe markdown rendering ---------- */

    function escapeHtml(value) {
        return String(value).replace(/[&<>"']/g, (ch) => ({
            "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
        })[ch]);
    }

    function inlineFormat(text) {
        return text
            .replace(/`([^`]+)`/g, "<code>$1</code>")
            .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
            .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
            .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    }

    function splitTableRow(line) {
        return line.replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
    }

    function isTableDelimiter(line) {
        if (!line.includes("|")) return false;
        const cells = splitTableRow(line);
        return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
    }

    function buildTable(header, rows) {
        const head = header.map((cell) => "<th>" + inlineFormat(cell) + "</th>").join("");
        const body = rows.map((row) => "<tr>" + row.map((cell) => "<td>" + inlineFormat(cell) + "</td>").join("") + "</tr>").join("");
        return '<div class="table-wrap"><table><thead><tr>' + head + "</tr></thead><tbody>" + body + "</tbody></table></div>";
    }

    function renderMarkdown(source) {
        const codeBlocks = [];
        const text = escapeHtml(source || "").replace(/```([^\n`]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
            const token = "\u0000CODE" + codeBlocks.length + "\u0000";
            const clean = code.replace(/\n$/, "");
            codeBlocks.push(
                '<div class="code-block"><div class="code-head"><span>' + (lang.trim() || "code") + "</span>" +
                '<button type="button" class="copy-code" data-code="' + encodeURIComponent(clean) + '">Copy</button></div>' +
                "<pre><code>" + clean + "</code></pre></div>"
            );
            return "\n" + token + "\n";
        });

        const parts = [];
        let listType = null;
        const closeList = () => {
            if (listType) { parts.push("</" + listType + ">"); listType = null; }
        };

        const lines = text.split("\n");
        for (let i = 0; i < lines.length; i++) {
            const trimmed = lines[i].trim();
            const nextLine = i + 1 < lines.length ? lines[i + 1].trim() : "";

            const codeMatch = trimmed.match(/^\u0000CODE(\d+)\u0000$/);
            if (codeMatch) {
                closeList();
                parts.push(codeBlocks[Number(codeMatch[1])]);
                continue;
            }
            if (!trimmed) { closeList(); continue; }

            if (trimmed.includes("|") && isTableDelimiter(nextLine)) {
                closeList();
                const header = splitTableRow(trimmed);
                i++;
                const rows = [];
                while (i + 1 < lines.length && lines[i + 1].trim() && lines[i + 1].trim().includes("|")) {
                    i++;
                    rows.push(splitTableRow(lines[i].trim()));
                }
                parts.push(buildTable(header, rows));
                continue;
            }

            const heading = trimmed.match(/^(#{1,4})\s+(.*)$/);
            if (heading) {
                closeList();
                const level = heading[1].length;
                parts.push("<h" + level + ">" + inlineFormat(heading[2]) + "</h" + level + ">");
                continue;
            }

            const bullet = trimmed.match(/^[-*]\s+(.*)$/);
            const numbered = trimmed.match(/^\d+[.)]\s+(.*)$/);
            if (bullet || numbered) {
                const wanted = bullet ? "ul" : "ol";
                if (listType !== wanted) { closeList(); parts.push("<" + wanted + ">"); listType = wanted; }
                parts.push("<li>" + inlineFormat((bullet || numbered)[1]) + "</li>");
                continue;
            }

            closeList();
            parts.push("<p>" + inlineFormat(trimmed) + "</p>");
        }
        closeList();
        return parts.join("");
    }

    /* ---------- Conversation list ---------- */

    function formatRelative(iso) {
        const time = new Date(iso).getTime();
        if (!Number.isFinite(time)) return "";
        const minutes = Math.floor((Date.now() - time) / 60000);
        if (minutes < 1) return "just now";
        if (minutes < 60) return minutes + "m ago";
        const hours = Math.floor(minutes / 60);
        if (hours < 24) return hours + "h ago";
        const days = Math.floor(hours / 24);
        if (days < 7) return days + "d ago";
        return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    }

    function conversationRow(conversation) {
        const row = document.createElement("div");
        row.className = "conversation" + (conversation.id === state.currentId ? " active" : "");
        row.dataset.id = conversation.id;

        const main = document.createElement("button");
        main.type = "button";
        main.className = "conv-main";
        main.innerHTML = '<span class="conv-copy"><span class="conv-title"></span><span class="conv-meta"></span></span>';
        $(".conv-title", main).textContent = conversation.title;
        $(".conv-meta", main).textContent = formatRelative(conversation.updated_at) + " · " + conversation.message_count + " msgs";

        const menu = document.createElement("button");
        menu.type = "button";
        menu.className = "conv-menu-btn";
        menu.setAttribute("aria-label", "More options for " + conversation.title);
        menu.innerHTML = ICONS.dots;

        row.append(main, menu);
        return row;
    }

    function renderSidebar() {
        const pinned = state.conversations.filter((c) => state.pinned.has(c.id));
        const recents = state.conversations.filter((c) => !state.pinned.has(c.id));

        $("#pinnedSection").hidden = pinned.length === 0;
        $("#pinnedList").replaceChildren(...pinned.map(conversationRow));
        $("#conversationList").replaceChildren(...recents.map(conversationRow));
        $("#listEmpty").hidden = state.conversations.length > 0;
    }

    /* ---------- Thread rendering ---------- */

    function buildEmptyState() {
        const wrap = document.createElement("div");
        wrap.className = "empty-state";
        wrap.innerHTML =
            '<div class="empty-mark">' + ICONS.spark + "</div>" +
            "<h2>Hey, I’m Cody.</h2>" +
            "<p>Ask me anything — I keep it short.</p>";
        return wrap;
    }

    function buildActions(content, key) {
        const row = document.createElement("div");
        row.className = "message-actions";
        row.innerHTML =
            '<button type="button" class="action-btn" data-action="copy" title="Copy" aria-label="Copy response">' + ICONS.copy + "</button>" +
            '<button type="button" class="action-btn" data-action="retry" title="Regenerate" aria-label="Regenerate response">' + ICONS.retry + "</button>" +
            '<button type="button" class="action-btn" data-action="up" title="Good response" aria-label="Good response">' + ICONS.up + "</button>" +
            '<button type="button" class="action-btn" data-action="down" title="Bad response" aria-label="Bad response">' + ICONS.down + "</button>";

        const savedFeedback = loadJson("cody.feedback." + key, "");
        if (savedFeedback) {
            const active = $('[data-action="' + savedFeedback + '"]', row);
            if (active) active.classList.add("active");
        }

        $$("[data-action]", row).forEach((button) => {
            button.addEventListener("click", () => {
                const action = button.dataset.action;
                if (action === "copy") {
                    copyText(content).then((ok) => { if (ok) flashCopied(button); });
                } else if (action === "retry") {
                    regenerate();
                } else {
                    const storageKey = "cody.feedback." + key;
                    const current = loadJson(storageKey, "");
                    const next = current === action ? "" : action;
                    saveJson(storageKey, next);
                    $$('[data-action="up"], [data-action="down"]', row).forEach((item) => {
                        item.classList.toggle("active", item.dataset.action === next);
                    });
                    toast(next ? (next === "up" ? "Thanks for the feedback" : "Feedback saved locally") : "Feedback removed");
                }
            });
        });
        return row;
    }

    function buildMessage(message) {
        const wrap = document.createElement("div");
        wrap.className = "message " + message.role;

        if (message.role === "user") {
            const bubble = document.createElement("div");
            bubble.className = "bubble";
            bubble.textContent = message.content;
            wrap.appendChild(bubble);
        } else {
            const label = document.createElement("div");
            label.className = "message-label";
            label.innerHTML = '<span class="mini-mark">' + ICONS.spark + "</span><span>Cody</span>";
            const body = document.createElement("div");
            body.className = "assistant-body";
            body.innerHTML = renderMarkdown(message.content);
            wrap.append(label, body, buildActions(message.content, message.created_at));
        }
        return wrap;
    }

    function buildErrorCard(error) {
        const card = document.createElement("div");
        card.className = "error-card";
        card.innerHTML = "<p></p><button type=\"button\" class=\"retry-button\">Retry</button>";
        $("p", card).textContent = error.message;
        $(".retry-button", card).addEventListener("click", () => {
            state.inlineError = null;
            renderThread();
            sendMessage(error.prompt, true);
        });
        return card;
    }

    function renderThread() {
        const inner = $("#threadInner");
        inner.replaceChildren();

        if (state.streaming) {
            state.atBottom = true;
        }

        if (!state.messages.length && !state.streaming) {
            inner.classList.add("is-empty");
            inner.appendChild(buildEmptyState());
            $("#suggestions").hidden = false;
            $("#threadTitle").textContent = "New chat";
            $("#deleteChat").hidden = true;
            return;
        }

        inner.classList.remove("is-empty");
        $("#suggestions").hidden = true;
        $("#deleteChat").hidden = !state.currentId;
        inner.append(...state.messages.map(buildMessage));
        if (state.live) inner.appendChild(state.live.el);
        if (state.inlineError && state.inlineError.id === state.currentId) {
            inner.appendChild(buildErrorCard(state.inlineError));
        }

        const current = state.conversations.find((c) => c.id === state.currentId);
        $("#threadTitle").textContent = current ? current.title : "New chat";
        scrollToBottom(true);
    }

    /* ---------- Scrolling ---------- */

    function isNearBottom() {
        const thread = $("#thread");
        return thread.scrollHeight - thread.scrollTop - thread.clientHeight < 90;
    }

    function scrollToBottom(force = false) {
        if (!force && !state.atBottom) return;
        const thread = $("#thread");
        thread.scrollTop = thread.scrollHeight;
        $("#jumpLatest").hidden = true;
        state.atBottom = true;
    }

    function followStream() {
        if (state.atBottom) scrollToBottom(true);
        else $("#jumpLatest").hidden = false;
    }

    /* ---------- Composer ---------- */

    function updateComposer() {
        const input = $("#input");
        const button = $("#sendButton");
        $("#composer").classList.toggle("is-streaming", state.streaming);
        input.disabled = state.streaming;
        button.disabled = !state.streaming && !input.value.trim();
        button.setAttribute("aria-label", state.streaming ? "Stop generating" : "Send message");
        button.title = state.streaming ? "Stop generating (Esc)" : "Send message";
        $("#charCount").textContent = input.value.length + " / 8000";
    }

    function autosize() {
        const input = $("#input");
        input.style.height = "auto";
        input.style.height = Math.min(input.scrollHeight, 190) + "px";
    }

    /* ---------- API ---------- */

    async function api(path, options = {}) {
        const response = await fetch(path, options);
        if (!response.ok) {
            let message = "Request failed (" + response.status + ")";
            try {
                const data = await response.json();
                if (data.error) message = data.error;
            } catch (_) {}
            throw new Error(message);
        }
        if (response.status === 204) return null;
        return response.json();
    }

    async function refreshConversations() {
        state.conversations = await api("/api/conversations");
        renderSidebar();
        const current = state.conversations.find((c) => c.id === state.currentId);
        if (current) $("#threadTitle").textContent = current.title;
    }

    async function createConversation() {
        const conversation = await api("/api/conversations", { method: "POST" });
        state.currentId = conversation.id;
        state.messages = [];
        state.inlineError = null;
        state.conversations.unshift({
            id: conversation.id,
            title: conversation.title,
            updated_at: conversation.updated_at,
            message_count: 0,
        });
        renderSidebar();
        renderThread();
        closeSidebar();
        focusInput();
    }

    async function openConversation(id) {
        if (state.streaming) stopStream();
        const conversation = await api("/api/conversations/" + encodeURIComponent(id));
        state.currentId = conversation.id;
        state.messages = conversation.messages || [];
        state.live = null;
        state.inlineError = null;
        renderSidebar();
        renderThread();
        closeSidebar();
        focusInput();
    }

    function focusInput() {
        if (!state.streaming) $("#input").focus();
    }

    function closeSidebar() {
        $("#app").classList.remove("sidebar-open");
        $("#scrim").hidden = true;
    }

    /* ---------- Streaming ---------- */

    function startAssistantMessage() {
        const wrap = document.createElement("div");
        wrap.className = "message assistant";
        wrap.innerHTML =
            '<div class="message-label"><span class="mini-mark">' + ICONS.spark + "</span><span>Cody</span></div>" +
            '<div class="thinking"><span class="thinking-dot"></span><span>Cody is thinking…</span></div>' +
            '<div class="assistant-body"></div>';
        $("#threadInner").appendChild(wrap);

        const live = {
            el: wrap,
            thinking: $(".thinking", wrap),
            body: $(".assistant-body", wrap),
            text: "",
        };
        state.live = live;
        state.atBottom = true;
        scrollToBottom(true);
        return live;
    }

    function updateLive(live) {
        if (live.thinking) {
            live.thinking.remove();
            live.thinking = null;
        }
        live.body.innerHTML = renderMarkdown(live.text);
        followStream();
    }

    function handleStreamEvent(raw, live) {
        let event = "message";
        let data = "";
        for (const line of raw.split("\n")) {
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) data += (data ? "\n" : "") + line.slice(5).replace(/^ /, "");
        }
        if (!data) return {};

        let payload;
        try { payload = JSON.parse(data); } catch (_) { return {}; }

        if (event === "delta") {
            live.text += payload.text || "";
            updateLive(live);
        } else if (event === "error") {
            return { error: payload.error || "Something went wrong. Try again." };
        } else if (event === "done") {
            return { done: true };
        }
        return {};
    }

    function finishAssistantMessage(live, stopped) {
        if (!live) return;
        if (live.thinking) { live.thinking.remove(); live.thinking = null; }
        if (!live.text) {
            live.el.remove();
            state.live = null;
            if (stopped) toast("Stopped");
            return;
        }
        if (!stopped) live.body.innerHTML = renderMarkdown(live.text);
        live.el.appendChild(buildActions(live.text, new Date().toISOString()));
        state.messages.push({ role: "assistant", content: live.text, created_at: new Date().toISOString() });
        state.live = null;
        if (stopped) toast("Stopped — partial reply kept");
        followStream();
    }

    function showStreamError(live, message, prompt, sentId) {
        if (state.currentId !== sentId) {
            if (live) live.el.remove();
            state.live = null;
            return;
        }
        state.live = null;
        state.inlineError = { message, prompt, id: sentId };
        state.atBottom = true;
        renderThread();
        scrollToBottom(true);
    }

    function stopStream() {
        if (state.controller) state.controller.abort();
    }

    async function sendMessage(raw, reuseLastUser = false) {
        if (state.streaming) return;
        const content = raw.trim();
        if (!content) return;
        if (content.length > 8000) { toast("Messages are limited to 8000 characters"); return; }
        state.inlineError = null;

        try {
            if (!state.currentId) await createConversation();
        } catch (err) {
            toast(err.message);
            return;
        }

        const sentId = state.currentId;
        const last = state.messages[state.messages.length - 1];
        if (!reuseLastUser || !last || last.role !== "user" || last.content !== content) {
            state.messages.push({ role: "user", content, created_at: new Date().toISOString() });
        }
        renderThread();

        state.streaming = true;
        const live = startAssistantMessage();
        updateComposer();

        const controller = new AbortController();
        state.controller = controller;

        try {
            const response = await fetch("/api/conversations/" + encodeURIComponent(sentId) + "/messages/stream", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ content }),
                signal: controller.signal,
            });

            if (!response.ok) {
                let message = "Request failed (" + response.status + ")";
                try {
                    const data = await response.json();
                    if (data.error) message = data.error;
                } catch (_) {}
                throw new Error(message);
            }
            if (!response.body) throw new Error("Streaming is not supported in this browser");

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";

            const consume = (rawEvent) => {
                const result = handleStreamEvent(rawEvent, live);
                if (result.error) throw new Error(result.error);
                return result;
            };

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                buffer = buffer.replace(/\r\n/g, "\n");
                let boundary;
                while ((boundary = buffer.indexOf("\n\n")) !== -1) {
                    const rawEvent = buffer.slice(0, boundary);
                    buffer = buffer.slice(boundary + 2);
                    consume(rawEvent);
                }
            }
            buffer = buffer.replace(/\r\n/g, "\n");
            if (buffer.trim()) consume(buffer);

            if (state.currentId === sentId) finishAssistantMessage(live, false);
            else live.el.remove();
        } catch (err) {
            if (err.name === "AbortError") {
                if (state.currentId === sentId) finishAssistantMessage(live, true);
                else live.el.remove();
            } else {
                showStreamError(live, err.message, content, sentId);
            }
        } finally {
            if (state.controller === controller) state.controller = null;
            state.streaming = false;
            state.live = null;
            updateComposer();
            if (state.currentId === sentId) {
                try { await refreshConversations(); } catch (_) {}
                renderThread();
            }
        }
    }

    function regenerate() {
        if (state.streaming) return;
        const lastUser = [...state.messages].reverse().find((m) => m.role === "user");
        if (lastUser) sendMessage(lastUser.content);
    }

    /* ---------- Menus and dialogs ---------- */

    function closePopover() {
        if (state.popover) {
            state.popover.remove();
            state.popover = null;
        }
    }

    function openConversationMenu(button, id) {
        closePopover();
        const isPinned = state.pinned.has(id);
        const menu = document.createElement("div");
        menu.className = "popover-menu";
        menu.innerHTML =
            '<button type="button" data-menu-action="pin">' + (isPinned ? ICONS.pinOff : ICONS.pin) +
            "<span>" + (isPinned ? "Unpin" : "Pin to sidebar") + "</span></button>" +
            '<button type="button" class="danger" data-menu-action="delete">' + ICONS.trash + "<span>Delete chat</span></button>";
        document.body.appendChild(menu);
        state.popover = menu;

        const rect = button.getBoundingClientRect();
        menu.style.top = Math.min(rect.bottom + 4, window.innerHeight - menu.offsetHeight - 8) + "px";
        menu.style.left = Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8) + "px";

        $('[data-menu-action="pin"]', menu).addEventListener("click", () => {
            if (isPinned) state.pinned.delete(id);
            else state.pinned.add(id);
            saveJson("cody.pinned", [...state.pinned]);
            closePopover();
            renderSidebar();
            toast(isPinned ? "Chat unpinned" : "Chat pinned");
        });

        $('[data-menu-action="delete"]', menu).addEventListener("click", () => {
            closePopover();
            if (state.currentId === id) {
                $("#deleteChat").click();
                return;
            }
            api("/api/conversations/" + encodeURIComponent(id), { method: "DELETE" })
                .then(() => {
                    state.conversations = state.conversations.filter((c) => c.id !== id);
                    state.pinned.delete(id);
                    saveJson("cody.pinned", [...state.pinned]);
                    renderSidebar();
                    toast("Chat deleted");
                })
                .catch((err) => toast(err.message));
        });
    }

    function handleConversationClick(event) {
        const row = event.target.closest(".conversation");
        if (!row) return;
        const menuButton = event.target.closest(".conv-menu-btn");
        if (menuButton) {
            event.stopPropagation();
            openConversationMenu(menuButton, row.dataset.id);
            return;
        }
        openConversation(row.dataset.id).catch((err) => toast(err.message));
    }

    function openSearch() {
        const dialog = $("#searchDialog");
        $("#searchInput").value = "";
        renderSearchResults("");
        dialog.showModal();
        setTimeout(() => $("#searchInput").focus(), 0);
    }

    function renderSearchResults(query) {
        const needle = query.trim().toLowerCase();
        const matches = state.conversations.filter((c) => !needle || c.title.toLowerCase().includes(needle));
        const container = $("#searchResults");
        if (!matches.length) {
            container.innerHTML = '<div class="search-empty">No chats found.</div>';
            return;
        }
        container.replaceChildren(...matches.map((conversation) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "search-result";
            button.innerHTML = "<strong></strong><span></span>";
            $("strong", button).textContent = conversation.title;
            $("span", button).textContent = formatRelative(conversation.updated_at) + " · " + conversation.message_count + " msgs";
            button.addEventListener("click", () => {
                $("#searchDialog").close();
                openConversation(conversation.id).catch((err) => toast(err.message));
            });
            return button;
        }));
    }

    async function copyText(text) {
        try {
            await navigator.clipboard.writeText(text);
            toast("Copied");
            return true;
        } catch (_) {
            const helper = document.createElement("textarea");
            helper.value = text;
            helper.style.position = "fixed";
            helper.style.opacity = "0";
            document.body.appendChild(helper);
            helper.select();
            let ok = false;
            try { ok = document.execCommand("copy"); } catch (_) {}
            helper.remove();
            toast(ok ? "Copied" : "Copy failed");
            return ok;
        }
    }

    /* ---------- Events ---------- */

    function bindEvents() {
        $$("[data-theme-option]").forEach((button) => {
            button.addEventListener("click", () => applyTheme(button.dataset.themeOption));
        });
        $("#themeToggle").addEventListener("click", () => {
            applyTheme(resolvedTheme(state.themePref) === "dark" ? "light" : "dark");
        });
        const media = window.matchMedia("(prefers-color-scheme: light)");
        if (media.addEventListener) media.addEventListener("change", () => {
            if (state.themePref === "system") applyTheme("system", false);
        });

        $("#menuButton").addEventListener("click", () => {
            $("#app").classList.add("sidebar-open");
            $("#scrim").hidden = false;
        });
        $("#sidebarClose").addEventListener("click", closeSidebar);
        $("#scrim").addEventListener("click", closeSidebar);

        $("#newChat").addEventListener("click", () => {
            createConversation().catch((err) => toast(err.message));
        });
        $("#conversationList").addEventListener("click", handleConversationClick);
        $("#pinnedList").addEventListener("click", handleConversationClick);
        document.addEventListener("click", (event) => {
            if (state.popover && !event.target.closest(".popover-menu") && !event.target.closest(".conv-menu-btn")) closePopover();
        });

        $("#searchOpen").addEventListener("click", openSearch);
        $("#searchInput").addEventListener("input", () => renderSearchResults($("#searchInput").value));
        $("#searchInput").addEventListener("keydown", (event) => {
            if (event.key === "Enter") {
                event.preventDefault();
                const first = $("#searchResults .search-result");
                if (first) first.click();
            }
        });

        $("#deleteChat").addEventListener("click", () => {
            if (!state.currentId) return;
            const current = state.conversations.find((c) => c.id === state.currentId);
            $("#confirmBody").textContent = "“" + (current ? current.title : "This chat") + "” and all its messages will be removed.";
            $("#confirmDialog").showModal();
        });
        $("#confirmDialog").addEventListener("close", async () => {
            if ($("#confirmDialog").returnValue !== "confirm") return;
            const id = state.currentId;
            if (!id) return;
            if (state.streaming) stopStream();
            try {
                await api("/api/conversations/" + encodeURIComponent(id), { method: "DELETE" });
                state.conversations = state.conversations.filter((c) => c.id !== id);
                state.pinned.delete(id);
                saveJson("cody.pinned", [...state.pinned]);
                state.currentId = null;
                state.messages = [];
                state.live = null;
                state.inlineError = null;
                renderSidebar();
                if (state.conversations.length) await openConversation(state.conversations[0].id);
                else await createConversation();
                toast("Chat deleted");
            } catch (err) {
                toast(err.message);
            }
        });

        const input = $("#input");
        input.addEventListener("input", () => { autosize(); updateComposer(); });
        input.addEventListener("keydown", (event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
                event.preventDefault();
                $("#composer").requestSubmit();
            }
        });
        $("#composer").addEventListener("submit", (event) => {
            event.preventDefault();
            if (state.streaming) { stopStream(); return; }
            const content = input.value;
            input.value = "";
            autosize();
            updateComposer();
            sendMessage(content);
        });

        document.addEventListener("keydown", (event) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
                event.preventDefault();
                openSearch();
            } else if (event.key === "Escape" && state.streaming && !$("#confirmDialog").open && !$("#searchDialog").open) {
                stopStream();
            }
        });

        $("#thread").addEventListener("scroll", () => {
            state.atBottom = isNearBottom();
            if (state.atBottom) $("#jumpLatest").hidden = true;
        });
        $("#jumpLatest").addEventListener("click", () => scrollToBottom(true));

        $("#threadInner").addEventListener("click", (event) => {
            const copyButton = event.target.closest(".copy-code");
            if (copyButton) {
                copyText(decodeURIComponent(copyButton.dataset.code)).then((ok) => {
                    if (ok) flashCopied(copyButton);
                });
            }
        });
    }

    /* ---------- Boot ---------- */

    async function init() {
        applyTheme(loadTheme(), false);
        state.pinned = new Set(loadJson("cody.pinned", []));
        bindEvents();
        renderSuggestions();
        renderSidebar();
        renderThread();
        updateComposer();

        try {
            await api("/api/health");
        } catch (_) {
            $("#offlineBanner").hidden = false;
        }

        try {
            await refreshConversations();
            if (state.conversations.length) await openConversation(state.conversations[0].id);
            else await createConversation();
        } catch (err) {
            $("#offlineBanner").hidden = false;
            toast(err.message);
        }
    }

    function renderSuggestions() {
        $("#suggestions").replaceChildren(...SUGGESTIONS.map((text) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "suggestion";
            button.textContent = text;
            button.addEventListener("click", () => {
                const input = $("#input");
                input.value = text;
                autosize();
                updateComposer();
                input.focus();
            });
            return button;
        }));
    }

    init();
})();
