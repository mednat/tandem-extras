// ==UserScript==
// @name        Tandem Enhancement Suite
// @description filter profiles by 1) gender (name/photo) 2) manual hidelist 3) already-chatted; various kbd shortcuts
// @license     MIT
// @match       *://app.tandem.net/*
// @require     https://cdn.jsdelivr.net/npm/face-api.js/dist/face-api.min.js
// @require     https://cdnjs.cloudflare.com/ajax/libs/crypto-js/4.2.0/crypto-js.min.js
// @grant       GM.setClipboard
// @grant       GM.setValue
// @grant       GM.getValue
// @grant       GM_getValues
// @grant       GM_registerMenuCommand
// @grant       GM.xmlHttpRequest
// ==/UserScript==

(() => {
'use strict';

const NAME_TABLE_URL = 'https://rawcdn.githack.com/mednat/tandem-extras/refs/heads/main/fb-leak_forename_male-probs.js';
let firstNameMaleProbs;
const FACEAPI_MODELS_URL ='https://raw.githubusercontent.com/justadudewhohacks/face-api.js/refs/heads/master/weights';


unsafeWindow.getFirstNameMaleProb = (firstName) => firstNameMaleProbs?.[firstName];

// Tandem markup. Keep deletion controls narrowly scoped to the reviewed conversation.
const card = '.L6PQWG_thumbnail';
const deleteMenu = 'button.Uh2fna_DeleteButton';
const sel = {
    grid: '.YZDwsa_grid',
    card,
    visibleCard: card + ':not(.L6PQWG_skeleton):not([style*="display: none"])',
    primaryPhoto: '.L6PQWG_picture img',
    cardImage: 'div img',
    highlighted: '.ZTDuoa_HighlightedProfileBanner, .YZDwsa_highlightedProfilesBanner',

    profilePhoto: 'img.UpCcUG_profilePicture',
    slides: '.nBS-dW_slides',
    arrow: direction => `i[name="arrow_${direction}"]`,
    closeSlides: '.lpg_Kq_outsideContent',

    conversation: '.Uh2fna_Conversation',
    chatName: id => `a[href="/community/${CSS.escape(id)}"] > h3`,
    chatPreview: '.XX3yqG_conversationPreview p',
    deleteMenu,
    deleteOption: deleteMenu + ' i[name="delete"]',
    deleteWarning: 'button.D-2Qra_warning',
};

// Elements owned by the userscript.
const ui = {
    painted: '[data-tes-color]',
    dismiss: 'button',
    backup: 'backup-reminder',
    openAll: 'openAllVisibleProfiles',
    batch: 'batchHide',
    notification: 'custom-notification',
};

const statusDot = document.createElement('span');
statusDot.style.cssText = 'position:fixed;bottom:12px;left:12px;width:10px;height:10px;border-radius:50%;box-shadow:0 0 0 2px white;z-index:10001';

let readyTimer;
function setStatus(state, message) {
    clearTimeout(readyTimer);
    if (state === 'ready' && statusDot.dataset.state === 'busy') {
        readyTimer = setTimeout(() => paintStatus(state, message), 500);
    } else {
        paintStatus(state, message);
    }
}

function paintStatus(state, message) {
    statusDot.dataset.state = state;
    statusDot.style.backgroundColor = { ready: '#15803d', busy: '#e89a05', error: '#d12c39' }[state];
    statusDot.title = `Tandem Extras · ${message}`;
}

const BLOCKED_LIST = 'blockedList';
const FOLLOWING_LIST = 'followingList';
const CHATTED_CACHE = 'chattedCache';
const HIDELIST = 'profileBlocklist'; //TODO: update GM storage varname
const PHOTO_GENDER_CACHE_KEY = 'photoGenderCache';

const LAST_BACKUP_CHATCACHE_SIZE = 'lastBackupChattedCacheSize';
const BACKUP_CHATCACHE_SIZE_INTERVAL = 50;
function showBackupReminder(delta) {
    if (document.getElementById(ui.backup)) return;
  
    const banner = document.createElement('div');
    banner.id = ui.backup;
    banner.innerHTML = `
        <div style="position:fixed;bottom:0;left:0;right:0;background:#f39c12;color:#fff;padding:8px;text-align:center;z-index:9999;font:14px sans-serif">
            📁 Time to backup userscript data, chattedCache grown by ${delta}! 
            <button style="margin-left:10px;background:#e67e22;border:none;color:#fff;padding:2px 8px;cursor:pointer">Dismiss</button>
        </div>`;
    document.body.appendChild(banner);

    banner.querySelector(ui.dismiss).onclick = async () => banner.remove();
}

function waitFor(check, description, root = document.body) {
    return new Promise((resolve, reject) => {
        const observer = new MutationObserver(test);
        const timer = setTimeout(() => {
            observer.disconnect();
            reject(new Error(`Timed out waiting for ${description}`));
        }, 5000);

        function test() {
            const result = check();
            if (!result) return;
            clearTimeout(timer);
            observer.disconnect();
            resolve(result);
        }

        observer.observe(root, { childList: true, subtree: true });
        test(); // The preceding click may have rendered the control synchronously.
    });
}

async function loadImage(url) {
    const img = new Image();
    let rsp;
    try {
        rsp = (await GM.xmlHttpRequest({
            method: 'GET',
            url,
            responseType: 'blob'
        })).response;
    } catch (err) {
        console.error(`loadImage err for url ${url}`);
        return Promise.reject(err);
    }

    return new Promise(async (resolve, reject) => Object.assign(img, {
        src: URL.createObjectURL(rsp),
        crossOrigin: 'anonymous',
        onload: () => { URL.revokeObjectURL(img.src); resolve(img); },
        onerror: reject
    }));
}

let deletingChats = false;

async function reviewDeletions(matches, phrase) {
    const dialog = document.createElement('dialog');
    dialog.style.cssText = 'max-width:min(36rem,85vw);padding:1rem;overflow-wrap:anywhere';
    const title = document.createElement('strong');
    title.textContent = `Delete ${matches.length} ${matches.length === 1 ? 'conversation' : 'conversations'} containing “${phrase}”?`;
    const list = document.createElement('ol');
    list.style.cssText = 'max-height:50vh;overflow:auto;white-space:pre-wrap';
    for (const { preview } of matches) {
        const item = document.createElement('li');
        item.textContent = preview;
        list.append(item);
    }
    const cancel = document.createElement('button');
    cancel.textContent = 'Cancel';
    cancel.autofocus = true;
    cancel.onclick = () => dialog.close();
    const remove = document.createElement('button');
    remove.textContent = `Delete all ${matches.length}`;
    remove.style.marginLeft = '1rem';
    remove.onclick = () => dialog.close('delete');
    dialog.append(title, list, cancel, remove);
    document.body.append(dialog);
    try {
        dialog.showModal();
        await new Promise(resolve => { dialog.onclose = resolve; });
        return dialog.returnValue === 'delete';
    } finally {
        dialog.remove();
    }
}

async function deleteChat({ chat, id, preview }) {
    function checkTarget() {
        if (!id || !chat.isConnected || chat.id !== id || chat.querySelector(sel.chatPreview)?.textContent !== preview) {
            throw new Error('Conversation changed. Stopping batch deletion.');
        }
    }

    checkTarget();
    if (document.querySelector(sel.deleteWarning)) throw new Error('Close the existing warning first.');
    chat.querySelector(sel.deleteMenu).click();
    const option = await waitFor(
        () => chat.querySelector(sel.deleteOption), 'delete option', chat
    );
    checkTarget();
    if (!option.isConnected || document.querySelector(sel.deleteWarning)) throw new Error('Unexpected delete menu state.');
    option.click();

    const button = await waitFor(() => document.querySelector(sel.deleteWarning), 'delete confirmation');
    checkTarget();
    if (!button.isConnected || button.disabled || document.querySelectorAll(sel.deleteWarning).length !== 1) {
        throw new Error('Cannot identify a single active confirmation. Stopping batch deletion.');
    }
    button.click();
    await waitFor(() => !document.querySelector(sel.deleteWarning), 'confirmation to close');
}

unsafeWindow.deleteChatsWithString = async (phrase) => {
    if (typeof phrase !== 'string' || !phrase.trim()) throw new Error('Enter a nonempty preview phrase.');
    if (deletingChats) throw new Error('A batch deletion is already running.');

    const matches = [...document.querySelectorAll(sel.conversation)]
        .map(chat => ({ chat, id: chat.id, preview: chat.querySelector(sel.chatPreview)?.textContent }))
        .filter(({ preview }) => preview?.includes(phrase));
    if (!matches.length) return;
    if (matches.some(({ id }) => !id)) throw new Error('Missing conversation ID. Stopping batch deletion.');

    deletingChats = true;
    try {
        if (!await reviewDeletions(matches, phrase)) return;
        for (const match of matches) await deleteChat(match);
    } finally {
        deletingChats = false;
    }
};

let autoCopyTimer;

function copyChatName(event) {
    // Use the physical key because Option changes the character on macOS.
    if (event.code !== 'KeyC' || !event.altKey || !event.shiftKey || event.metaKey || event.ctrlKey ||
        event.repeat || event.isComposing || event.defaultPrevented) return;
    const id = location.pathname.match(/\/chats\/([^/]+)\/?$/)?.[1];
    if (!id) return;
    event.preventDefault();
    clearTimeout(autoCopyTimer);
    writeChatName(chatName(id));
}

function chatName(id) {
    // Wide layouts can show the same chat name in more than one heading.
    const names = new Set();
    for (const el of document.querySelectorAll(sel.chatName(id))) {
        const text = el.textContent.trim();
        if (text && el.getClientRects().length) names.add(text);
    }
    return names.size === 1 && [...names][0];
}

function autoCopyChatName(id) {
    const deadline = Date.now() + 5000;
    function check() {
        if (Date.now() >= deadline) return;
        const name = chatName(id);
        if (name) writeChatName(name);
        else autoCopyTimer = setTimeout(check, 100);
    }
    check();
}

async function writeChatName(name) {
    const notice = document.createElement('div');
    notice.setAttribute('role', 'status');
    notice.style.cssText = 'position:fixed;bottom:30px;left:12px;z-index:10001;background:#222;color:white;padding:8px';
    if (!name) {
        notice.textContent = 'Could not identify the chat name';
    } else {
        try {
            await GM.setClipboard(name);
            notice.textContent = `Copied ${name}`;
        } catch {
            notice.textContent = 'Could not write to clipboard';
        }
    }
    document.body.append(notice);
    setTimeout(() => notice.remove(), 1800);
}

async function recordChatVisit(id) {
    if (!id || id === 'chats') return; // No conversation selected.

    const chatted = await GM.getValue(CHATTED_CACHE, []);
    if (!chatted.includes(id)) {
        await GM.setValue(CHATTED_CACHE, [...chatted, id]);
    }
}

const profileHandler = (() => {
    function navigateSlideshow(direction) {
        const slidesDiv = document.querySelector(sel.slides);
        if (!slidesDiv) return document.querySelector(sel.profilePhoto)?.click(); // open slideshow
        slidesDiv.querySelector(sel.arrow(direction))?.click();
    }

    function createAlertBanner(textContent, backgroundColor) {
        const notification = document.createElement('div');
        Object.assign(notification.style, {
            position: 'fixed',
            top: '65px',
            width: '100%',
            textAlign: 'center',
            padding: '10px',
            color: '#fff',
        });
        notification.className = ui.notification;

        notification.textContent = textContent;
        notification.style.backgroundColor =  backgroundColor;

        document.body.appendChild(notification);
    }

    async function toggleHidelistInclusion() {
        const hidelist = new Set(await GM.getValue(HIDELIST, []));

        const id = location.pathname.split('/').pop();
        console.debug('profile ID to toggle hiding is: ', id);

        const deleted = hidelist.delete(id);
        await GM.setValue(HIDELIST, [...(deleted ? hidelist : hidelist.add(id))]);
        createAlertBanner(`Profile ${id} ${deleted ? 'removed from' : 'added to'} hidelist.`, deleted ? 'rgb(55, 255, 142)' : 'rgb(255, 55, 112)');
    }

    const HIDE_COOLDOWN_MS = 400;
    let lastHidePress = -Infinity;

    function onProfileKeydown(e) {
        if (e.key === 'b') {
            if (e.repeat || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
            if (e.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
            if (e.timeStamp - lastHidePress < HIDE_COOLDOWN_MS) return;

            lastHidePress = e.timeStamp;
            return toggleHidelistInclusion();
        }

        ({
            'ArrowLeft': () => navigateSlideshow('back'),
            'ArrowUp': () => navigateSlideshow('back'),
            'ArrowRight': () => navigateSlideshow('forward'),
            'ArrowDown': () => navigateSlideshow('forward'),
            ' ': () => navigateSlideshow('forward'),
            'Escape': () => document.querySelector(sel.closeSlides)?.click(), // exit slideshow
        }[e.key]?.());
    }

    async function visit() {
        document.addEventListener('keydown', onProfileKeydown);
    }

    function cleanup() {
        lastHidePress = -Infinity;
        document.removeEventListener('keydown', onProfileKeydown);
        document.querySelectorAll(`.${ui.notification}`)?.forEach(el => el.remove());
    }

    return { visit, cleanup };
})();

// Observation only. Use the existing listings thumbnail URL, never the profile-page image.
const photoTracking = (() => {
    const DAY = 86400000;
    let ids, stats, dirtyIds, timer;

    function load() {
        if (stats) return;
        const saved = GM_getValues(['photoIds', 'photoObservations']);
        ids = saved.photoIds ?? {};
        stats = saved.photoObservations ?? {
            start: Date.now(), visits: 0, comparisons: 0, changes: 0,
            hiddenComparisons: 0, hiddenChanges: 0, peakChanges: 0, rapidReturns: 0, recent: {}
        };
    }

    // Batch observation writes. A listings visit counts each profile at most once.
    function flush() {
        if (!timer) return;
        clearTimeout(timer);
        timer = null;
        if (dirtyIds) GM.setValue('photoIds', ids).catch(console.error);
        dirtyIds = false;
        GM.setValue('photoObservations', stats).catch(console.error);
    }

    function observe(visit, cards, chatted, hidden) {
        const now = Date.now();
        for (const card of cards) {
            const id = card.id;
            if (!id || chatted.has(id) || visit.observed?.has(id)) continue;
            const src = card.querySelector(sel.primaryPhoto)?.src;
            const prefix = src?.match(/\/([a-f0-9]{6})[a-f0-9]{26}\.jpg(?:[?#]|$)/i)?.[1].toLowerCase();
            if (!prefix) continue;

            if (!visit.observed) {
                load();
                visit.observed = new Set();
                visit.changes = 0;
                stats.visits++;
                for (const [key, entry] of Object.entries(stats.recent)) {
                    if (now - entry.at > DAY) delete stats.recent[key];
                }
            }
            visit.observed.add(id);
            const old = ids[id];
            if (typeof old === 'string') {
                stats.comparisons++;
                if (hidden.has(id)) stats.hiddenComparisons++;
                if (old !== prefix) {
                    stats.changes++;
                    stats.peakChanges = Math.max(stats.peakChanges, ++visit.changes);
                    if (hidden.has(id)) stats.hiddenChanges++;
                    const last = stats.recent[id];
                    if (last?.from === prefix && now - last.at <= DAY) stats.rapidReturns++;
                    stats.recent[id] = { from: old, at: now };
                }
            }
            if (old !== prefix) {
                ids[id] = prefix;
                dirtyIds = true;
            }
            timer ??= setTimeout(flush, 3000);
        }
        if (stats && now - stats.start >= 21 * DAY && !stats.reviewed && !visit.review) {
            const button = document.createElement('button');
            button.textContent = 'Review photo stats';
            button.style.cssText = 'position:fixed;bottom:112px;left:32px;z-index:10001;padding:5px';
            button.onclick = () => {
                report();
                alert(`Photo tracking · ${stats.visits} listings visits
${stats.hiddenChanges} filename changes in ${stats.hiddenComparisons} repeat sightings of hidden profiles.
Nothing was unhidden. Run photoStats() in the console for the full summary.`);
                stats.reviewed = true;
                button.remove();
                timer ??= setTimeout(flush, 0);
            };
            document.body.appendChild(button);
            visit.review = button;
        }
    }

    function report() {
        const stored = stats ?? GM_getValues(['photoObservations']).photoObservations;
        if (!stored) return console.info('No photos observed yet.');
        const { start, recent, reviewed, ...counts } = stored;
        console.table({ days: Math.floor((Date.now() - start) / DAY), ...counts });
    }

    unsafeWindow.photoStats = report;
    window.addEventListener('pagehide', flush);
    function leave() {
        flush();
        ids = stats = null;
    }

    return { observe, leave };
})();

const listingsHandler = (() => {
    function getStyleForGender(nameMP, faceMP, mpThreshold) {
        const myPink = 'rgba(255, 119, 149, .99)';
        const myPurple = 'rgba(250, 128, 250, .99)';
        const myIndigo = 'rgba(167, 120, 255, .99)';
        const myAqua = 'rgba(120, 255, 203, 0.99)';
        const myLime = 'rgba(203, 255, 120, 0.99)';

        /* TODO: combine scores better -- current hiding logic:
            - if only one MP, if significiantly high, hide TODO: make dynamic
            - if both near enough to threshold, hide
            - if one passes threshold and other ambig enough, hide
            - if name significantly high and face not significantly low, hide

            - average for color indicator if the two MPs aren't too far apart
            

            [] independently controle faceMP and nameMP?
        */

        if (!faceMP && !nameMP) return {};
        if (!faceMP) return (nameMP > 0.90) ? { display: 'none' } : { backgroundColor: `${myPink.split('.')[0]}${1-(nameMP || 0.01)})` };
        if (!nameMP) return (faceMP > 0.90) ? { display: 'none' } : { backgroundColor: `${myIndigo.split('.')[0]}${1-(faceMP || 0.01)})` };

        if (nameMP > mpThreshold*0.9 && faceMP > mpThreshold*0.9) return { display: 'none' };

        if (Math.min(nameMP,faceMP) > 0.4 && Math.max(nameMP, faceMP) > mpThreshold) return { display: 'none' };

        if (nameMP > 0.95 && faceMP > 0.1) return { display: 'none' };
        if (nameMP > 0.98 && faceMP > 0.05) return { display: 'none' };

        if (Math.abs(faceMP - nameMP) < 0.3) {
            const aveMP = (faceMP + nameMP) / 2;
            return { backgroundColor: `${myPurple.split('.')[0]}${1-(aveMP || 0.01)})` };
        } else if (nameMP < faceMP) {
            return { backgroundColor: `${myLime.split('.')[0]}${1-(nameMP || 0.01)})` };
        } else {
            return { backgroundColor: `${myAqua.split('.')[0]}${1-(faceMP || 0.01)})` };
        }
    }

    function getGenderByName(rawName) {
        if (!firstNameMaleProbs) return;
        const name = rawName.toLowerCase();
        const plainName = name.normalize("NFD").replace(/[\u0300-\u036f]/g, ""); //no unicode combining chars e.g. diacritics

        if (name in firstNameMaleProbs) return firstNameMaleProbs[name];
        if (plainName in firstNameMaleProbs) {
            console.debug(`found unplain name ${rawName} as ${plainName} in gender lookup`);
            return firstNameMaleProbs[plainName];
        }

        const nameToks = name.split(/[-\s]/);
        const probs = nameToks.map(tok => firstNameMaleProbs[tok]).filter(Boolean);
        if (probs.length) {
            console.debug(`found multi-name ${rawName} in gender lookup with toks ${nameToks}, probs=${JSON.stringify(probs)}`);
            return probs.reduce((sum,p) => sum + p, 0) / probs.length;
        }
    }

    async function getGenderByPhoto(img) {
        const results = await faceapi.detectSingleFace(img).withAgeAndGender();
        if (results) return results.gender === 'male' ? results.genderProbability : 1 - results.genderProbability;
    }

    async function getGenderByPhotoAndCache(imgSrc, id, photoGenderCache, visit) {
        if (id in photoGenderCache) return photoGenderCache[id];
        if (!visit.canClassify) return;

        try {
            const img = await loadImage(imgSrc);
            if (visit !== activeVisit) return;
            const faceGender = await getGenderByPhoto(img);
            if (!faceGender) return console.debug(`no faceapi gender result for ID ${id}`);

            console.debug(`face-api result for id ${id}: ${faceGender} male probability`);
            return photoGenderCache[id] = faceGender;
        } catch (err) { console.error(`error getting face gender for id ${id}`, err); }
    }

    const colorsEnabled = () => GM_getValues(['showClassificationColors']).showClassificationColors ?? true;
    let showColors = true;

    function paintCard(el, color) {
        el.dataset.tesColor = color;
        el.style.backgroundColor = showColors ? color : '';
    }

    GM_registerMenuCommand('Toggle classification colors', async () => {
        showColors = !colorsEnabled();
        await GM.setValue('showClassificationColors', showColors);
        for (const el of document.querySelectorAll(ui.painted)) {
            el.style.backgroundColor = showColors ? el.dataset.tesColor : '';
        }
    });

    let gTagHidden = { 'm': true, 'f': false };
    unsafeWindow.toggleShowProfilesByGTag = (g) => { // g: 'm' | 'f'
        const gprofs = [...document.querySelectorAll(sel.card)].filter(el => el.gTag == g);
        if(!gTagHidden[g]) {
            console.debug(`hiding ${g}-tagged profiles...`);
            gprofs.forEach(el => el.style.display = 'none');
            gTagHidden[g] = true;
        } else {
            console.debug(`unhiding ${g}-tagged profiles...`);
            gprofs.forEach(el => {
                el.style.display = '';
                if (g == 'm') paintCard(el, 'rgba(174, 144, 82, 0.79)');
            });
            gTagHidden[g] = false;
        }
    }

    const maleProbThreshold = 0.8;

    function addOpenAllVisibleProfilesButton() {
        const btn = document.createElement('button');
        btn.id = ui.openAll;
        btn.textContent = 'open all';
        btn.style.cssText = 'position:fixed; bottom:60px; left:10px; z-index:10000; padding:10px;';

        btn.addEventListener('click', () => {
            btn.blur(); // Don't let Space reopen the batch when returning to listings.
            document.querySelectorAll(sel.visibleCard).forEach(el => window.open(el.href, '_blank'));
        });

        document.body.appendChild(btn);
    } 

    function addBatchHideButton() {
        const btn = document.createElement('button');
        btn.id = ui.batch;
        btn.textContent = 'batch hide';
        btn.style.cssText = 'position:fixed; bottom:10px; left:10px; z-index:10000; padding:10px;';

        btn.addEventListener('click', async () => {
            const hidelist = new Set(await GM.getValue(HIDELIST, []));

            selectedForBatchHide.forEach(el => {
                hidelist.add(el.id);
                el.style.display = 'none';
            });

            await GM.setValue(HIDELIST, [...hidelist]);
            selectedForBatchHide.clear();
        });

        document.body.appendChild(btn);
    }

    const selectedForBatchHide = new Set();
    function onGridClick(e) {
        if (!e.altKey) return;
        const el = e.target.closest(sel.visibleCard);
        if (!el?.id) return;
        e.preventDefault();
        e.stopPropagation();
        if (selectedForBatchHide.delete(el)) {
            el.style.outline = '';
        } else {
            selectedForBatchHide.add(el);
            el.style.outline = '2px solid blue';
        }
    }

    let activeVisit;
    let modelsReady;
    let namesReady;

    async function loadNames() {
        try {
            const { status, responseText } = await GM.xmlHttpRequest({
                method: 'GET', url: NAME_TABLE_URL, timeout: 15000,
            });
            if (status !== 200) throw new Error('Name table request failed');
            // The existing file wraps a JSON object in a window assignment. Never execute it.
            const start = responseText.indexOf('{');
            const end = responseText.lastIndexOf('}');
            if (start < 0 || end <= start) throw new Error('Invalid name table');
            firstNameMaleProbs = JSON.parse(responseText.slice(start, end + 1));
            return true;
        } catch {
            console.warn('[Tandem Extras] Name table unavailable. Using photo scores only.');
            return false;
        }
    }

    async function loadModels() {
        try {
            await faceapi.nets.ssdMobilenetv1.loadFromUri(FACEAPI_MODELS_URL);
            await faceapi.nets.ageGenderNet.loadFromUri(FACEAPI_MODELS_URL);
            return true;
        } catch (err) {
            console.error('Photo models unavailable. Using cached results and names.', err);
            return false;
        }
    }

    async function filterProfiles(visit) {
        if (visit !== activeVisit) return;
        document.querySelector(sel.highlighted)?.style.setProperty('display', 'none');

        const hidden = new Set(await GM.getValue(HIDELIST, []));
        const chatted = new Set(await GM.getValue(CHATTED_CACHE, []));
        const photoCache = await GM.getValue(PHOTO_GENDER_CACHE_KEY, {});
        if (visit !== activeVisit) return;

        let changed = false;
        const profiles = [...visit.grid.querySelectorAll(sel.visibleCard)];
        try {
            photoTracking.observe(visit, profiles, chatted, hidden);
        } catch (err) {
            console.error('Photo observation failed', err);
        }
        await Promise.all(profiles.map(async el => {
            const id = el.id;
            if (!id || visit.filtered.get(el) === id) return;
            if (hidden.has(id) || chatted.has(id)) {
                el.style.display = 'none';
                return;
            }

            if (visit.namesLoaded === undefined) return;
            const img = el.querySelector(sel.cardImage);
            if (!img?.src || !img.alt) return;
            try {
                const nameMP = getGenderByName(img.alt);
                const cached = id in photoCache;
                if (!cached && visit.canClassify === undefined) return; // Waiting for models.
                const faceMP = await getGenderByPhotoAndCache(img.src, id, photoCache, visit);
                if (!cached && id in photoCache) changed = true;
                if (visit !== activeVisit || el.id !== id || !visit.grid.contains(el)) return;

                const style = getStyleForGender(nameMP, faceMP, maleProbThreshold);
                if (style.display) el.style.display = style.display;
                if (style.backgroundColor) paintCard(el, style.backgroundColor);
                el.gTag = el.style.display === 'none' ? 'm' : 'f';
                Object.assign(el.dataset, { nameMP: String(nameMP), faceMP: String(faceMP) });
                visit.filtered.set(el, id);
            } catch (err) {
                visit.filterError = true;
                console.error(`filterProfiles error for ${id}`, err);
            }
        }));
        if (changed && visit === activeVisit) await GM.setValue(PHOTO_GENDER_CACHE_KEY, photoCache);
    }

    function reportStatus(visit) {
        if (visit !== activeVisit || visit.queued) return;
        if (visit.filterError) return setStatus('error', 'Filtering error. Check the console.');
        if (!visit.grid?.isConnected) return setStatus('busy', 'Waiting for listings');
        if (visit.namesLoaded === undefined) return setStatus('busy', 'Loading name table');
        if (visit.canClassify === undefined) return setStatus('busy', 'Loading photo models');
        if (!visit.canClassify) return setStatus('error', 'Photo models unavailable');
        if (!visit.namesLoaded) return setStatus('error', 'Name table unavailable. Using photo scores only.');
        const cards = [...document.querySelectorAll(sel.visibleCard)];
        const outside = cards.filter(el => !visit.grid.contains(el)).length;
        const missing = cards.filter(el => !el.id).length;
        const pending = cards.filter(el => !el.id || visit.filtered.get(el) !== el.id).length;
        const summary = `${pending} of ${cards.length} visible cards unchecked · ${outside} outside grid · ${missing} missing ID`;
        setStatus(pending ? 'error' : 'ready', summary);
    }

    statusDot.addEventListener('mouseenter', () => {
        if (activeVisit && !activeVisit.filtering) reportStatus(activeVisit);
    });

    function watchGrid(visit) {
        function queueFilter() {
            if (visit.queued) return;
            visit.queued = true;
            setStatus('busy', 'Filtering profiles');
            visit.queue = visit.queue.then(() => {
                visit.queued = false;
                visit.filtering = true;
                return filterProfiles(visit);
            }).catch(err => {
                visit.filterError = true;
                console.error('filterProfiles error', err);
            }).then(() => {
                visit.filtering = false;
                reportStatus(visit);
            });
        }

        function findGrid() {
            if (visit !== activeVisit || visit.grid?.isConnected) return;
            setStatus('busy', 'Waiting for listings');
            const grid = document.querySelector(sel.grid);
            if (!grid) return;

            if (!visit.grid) {
                addBatchHideButton();
                addOpenAllVisibleProfilesButton();
            } else {
                visit.grid.removeEventListener('click', onGridClick, true);
                selectedForBatchHide.clear();
            }
            visit.grid = grid;
            grid.addEventListener('click', onGridClick, true);
            visit.cards.disconnect();
            visit.cards.observe(grid, { childList: true, subtree: true });
            queueFilter();
        }

        visit.cards = new MutationObserver(queueFilter);
        visit.page = new MutationObserver(findGrid);
        visit.page.observe(document.body, { childList: true, subtree: true });
        findGrid();
        namesReady.then(loaded => {
            if (!loaded) namesReady = null; // Retry on the next listings visit.
            if (visit !== activeVisit) return;
            visit.namesLoaded = loaded;
            if (visit.grid) queueFilter();
        });
        modelsReady.then(loaded => {
            if (!loaded) modelsReady = null; // Retry on the next visit.
            if (visit !== activeVisit) return;
            visit.canClassify = loaded;
            if (visit.grid) queueFilter();
        });
    }

    async function visit() {
        setStatus('busy', 'Waiting for listings');
        void saveFollowingAndBlockedLists();
        showColors = colorsEnabled();
        namesReady ??= loadNames();
        modelsReady ??= loadModels();
        const current = {
            filtered: new WeakMap(),
            queue: Promise.resolve(),
        };
        activeVisit = current;
        watchGrid(current);

        const size = (await GM.getValue(CHATTED_CACHE, [])).length;
        const lastBackupSize = await GM.getValue(LAST_BACKUP_CHATCACHE_SIZE, 0);
        const delta = size - lastBackupSize;
        if (current === activeVisit && delta >= BACKUP_CHATCACHE_SIZE_INTERVAL) showBackupReminder(delta);
    }

    function cleanup() {
        if (!activeVisit) return;
        photoTracking.leave();
        activeVisit.review?.remove();
        activeVisit.page.disconnect();
        activeVisit.cards.disconnect();
        activeVisit.grid?.removeEventListener('click', onGridClick, true);
        activeVisit = null;
        document.getElementById(ui.batch)?.remove();
        document.getElementById(ui.openAll)?.remove();
        for (const el of selectedForBatchHide) el.style.outline = '';
        selectedForBatchHide.clear();
    }

    return { visit, cleanup };
})();

function encodeUserId(userId) { return encodeURIComponent(btoa(userId)); } // numerical -> string found in profile URLs

const ENCRYPTION_KEY = '58Dypu5HvdjTBbz3RRlWBK2PNCZF0OW612DRQKqMSXTJOcuc0uU9MltrVNDlJae8B18nZgzTPnUWq3S5';
async function fetchData(path, action, args) {
    const payload = JSON.stringify({"action":action,"arguments":args});

    const rsp = await GM.xmlHttpRequest({
        method: 'POST',
        url: 'https://app.tandem.net/api/funtik'+path,
        headers: { 'Content-Type': 'application/json' },
        data: JSON.stringify({ payload: CryptoJS.AES.encrypt(payload, ENCRYPTION_KEY).toString() }),
    });

    const body = rsp.responseText || '';
    const type = rsp.responseHeaders?.match(/^content-type:\s*([^\r\n]+)/im)?.[1] || 'unknown';
    const info = `HTTP ${rsp.status}, ${type}, ${body.length} chars`;
    if (!(rsp.status >= 200 && rsp.status < 300)) {
        throw new Error(`Request failed (${info})`);
    }

    let encrypted, decoded;
    try {
        encrypted = JSON.parse(body);
    } catch {
        throw new Error(`Invalid response JSON (${info})`);
    }
    try {
        decoded = CryptoJS.AES.decrypt(encrypted, ENCRYPTION_KEY).toString(CryptoJS.enc.Utf8);
    } catch {
        throw new Error(`Could not decode response (${info})`);
    }
    try {
        return JSON.parse(decoded)?.response;
    } catch {
        throw new Error(`Invalid decoded JSON (${info})`);
    }
}

function saveFollowingAndBlockedLists() {
    async function saveList(key, action) {
        try {
            // TODO: fetch subsequent pages for lists longer than 100.
            const users = await fetchData('/v2/users', action, { limit: 100 });
            if (!Array.isArray(users) || !users.every(user => {
                const id = user?.id;
                return (typeof id === 'number' || typeof id === 'string') && /^\d+$/.test(id);
            })) {
                throw new Error('Expected a list of users with numeric IDs');
            }
            await GM.setValue(key, users.map(user => encodeUserId(user.id)));
        } catch (err) {
            console.error(`[Tandem Extras] Could not save ${key}`, err?.message || 'Request failed');
        }
    }

    return Promise.all([
        saveList(FOLLOWING_LIST, 'v2/users#listFollowing'),
        saveList(BLOCKED_LIST, 'v2/users#listBlocked'),
    ]);
}

if (window.scriptInitialized) return; // in case of multiple script injections
window.scriptInitialized = true;
document.body.appendChild(statusDot);

async function handlePathChange(path, previousPath) {
    clearTimeout(autoCopyTimer);
    console.log(`path is ${path}`);

    const listings = ['/', '/en', '/community', '/community/near'].includes(path);
    statusDot.style.bottom = listings ? '120px' : '12px';
    clearTimeout(readyTimer);
    if (!listings) paintStatus('ready', 'Script running');
    listingsHandler.cleanup();
    profileHandler.cleanup();

    document.removeEventListener('keydown', copyChatName);
    if (path.includes('/chats')) {
        document.addEventListener('keydown', copyChatName);
        const id = path.match(/^\/chats\/([^/]+)\/?$/)?.[1];
        if (id && id !== 'near' && previousPath?.replace(/\/$/, '') === `/community/${id}`) {
            autoCopyChatName(id);
        }
        return recordChatVisit(path.split('/').pop());
    }
    if (listings) return listingsHandler.visit();
    if (path.includes('/community')) return profileHandler.visit(path.split('/').pop());
}

let lastPath;
function syncPath() {
    const path = location.pathname;
    if (path === lastPath) return;
    let previousPath = lastPath;
    // Only consult the referrer on a fresh navigation, never a reload or history restore.
    if (previousPath === undefined && document.referrer &&
        performance.getEntriesByType('navigation')[0]?.type === 'navigate') {
        const from = new URL(document.referrer);
        if (from.origin === location.origin) previousPath = from.pathname;
    }
    lastPath = path;
    handlePathChange(path, previousPath).catch(err => {
        if (lastPath === path) setStatus('error', 'Page setup failed. Check the console.');
        console.error('[Tandem Extras] Page setup failed', err);
    });
}

syncPath();
window.navigation?.addEventListener('currententrychange', syncPath);
window.addEventListener('pagehide', () => clearTimeout(autoCopyTimer));

GM_registerMenuCommand('Download Tandem backup', async () => {
    let chatCount;
    try {
        const data = GM_getValues([CHATTED_CACHE, BLOCKED_LIST, FOLLOWING_LIST, HIDELIST]);
        chatCount = data[CHATTED_CACHE]?.length ?? 0;
        const file = new Blob([JSON.stringify(data)], { type: 'application/json' });
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const link = document.createElement('a');
        link.download = `tandem-backup-${timestamp}.json`;
        link.href = URL.createObjectURL(file);
        // Give Firefox time to start the download before releasing the file.
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
        link.click();
    } catch (err) {
        console.error('[Tandem Extras] Backup failed', err);
        alert('Could not create the Tandem backup. Check the console for details.');
        return;
    }

    try {
        await GM.setValue(LAST_BACKUP_CHATCACHE_SIZE, chatCount);
        document.getElementById(ui.backup)?.remove();
    } catch (err) {
        console.error('[Tandem Extras] Could not reset the backup reminder', err);
        alert('Download started, but the backup reminder could not be reset.');
    }
});
})();
