// ==UserScript==
// @name        Tandem Enhancement Suite
// @description filter profiles by 1) gender (name/photo) 2) manual hidelist 3) already-chatted; various kbd shortcuts
// @license     MIT
// @match       *://app.tandem.net/*
// @require     https://cdn.jsdelivr.net/npm/face-api.js/dist/face-api.min.js
// @require     https://rawcdn.githack.com/mednat/tandem-extras/refs/heads/main/fb-leak_forename_male-probs.js
// @require     https://cdnjs.cloudflare.com/ajax/libs/crypto-js/4.2.0/crypto-js.min.js
// @grant       GM.setValue
// @grant       GM.getValue
// @grant       GM_listValues
// @grant       GM_getValues
// @grant       GM_registerMenuCommand
// @grant       GM.xmlHttpRequest
// @grant       GM.notification
// @top-level-await
// ==/UserScript==

'use strict';

const firstNameMaleProbs = window.firstNameMaleProbs;
const FACEAPI_MODELS_URL ='https://raw.githubusercontent.com/justadudewhohacks/face-api.js/refs/heads/master/weights';


unsafeWindow.getFirstNameMaleProb = (firstName) => firstNameMaleProbs[firstName];

const statusDot = document.createElement('span');
statusDot.style.cssText = 'position:fixed;bottom:12px;left:12px;width:10px;height:10px;border-radius:50%;box-shadow:0 0 0 2px white;z-index:10001';

function setStatus(state, message) {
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
    if (document.getElementById('backup-reminder')) return;
  
    const banner = document.createElement('div');
    banner.id = 'backup-reminder';
    banner.innerHTML = `
        <div style="position:fixed;bottom:0;left:0;right:0;background:#f39c12;color:#fff;padding:8px;text-align:center;z-index:9999;font:14px sans-serif">
            📁 Time to backup userscript data, chattedCache grown by ${delta}! 
            <button onclick="this.parentElement.parentElement.remove()" style="margin-left:10px;background:#e67e22;border:none;color:#fff;padding:2px 8px;cursor:pointer">Dismiss</button>
        </div>`;
    document.body.appendChild(banner);

    banner.querySelector('button').onclick = async () => banner.remove();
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

const deleteWarning = 'button.D-2Qra_warning';
const chatPreview = '.XX3yqG_conversationPreview p';
let deletingChats = false;

async function deleteChat(chat, id, phrase) {
    function checkTarget() {
        if (!chat.isConnected || chat.id !== id || !chat.querySelector(chatPreview)?.textContent.includes(phrase)) {
            throw new Error('Conversation changed. Stopping batch deletion.');
        }
    }

    checkTarget();
    if (document.querySelector(deleteWarning)) throw new Error('Close the existing warning first.');
    chat.querySelector('button.Uh2fna_DeleteButton').click();
    const option = await waitFor(
        () => chat.querySelector('button.Uh2fna_DeleteButton i[name="delete"]'), 'delete option', chat
    );
    checkTarget();
    if (!option.isConnected || document.querySelector(deleteWarning)) throw new Error('Unexpected delete menu state.');
    option.click();

    const button = await waitFor(() => document.querySelector(deleteWarning), 'delete confirmation');
    checkTarget();
    if (!button.isConnected || button.disabled || document.querySelectorAll(deleteWarning).length !== 1) {
        throw new Error('Cannot identify a single active confirmation. Stopping batch deletion.');
    }
    button.click();
    await waitFor(() => !document.querySelector(deleteWarning), 'confirmation to close');
}

unsafeWindow.deleteChatsWithString = async (phrase) => {
    if (typeof phrase !== 'string' || !phrase.trim()) throw new Error('Enter a nonempty preview phrase.');
    if (deletingChats) throw new Error('A batch deletion is already running.');

    const matches = [...document.querySelectorAll('.Uh2fna_Conversation')]
        .filter(chat => chat.querySelector(chatPreview)?.textContent.includes(phrase))
        .map(chat => ({ chat, id: chat.id }));
    if (!matches.length) return;
    const count = matches.length;
    if (!confirm(`Delete ${count} ${count === 1 ? 'chat' : 'chats'} whose preview contains "${phrase}"?`)) return;

    deletingChats = true;
    try {
        for (const { chat, id } of matches) await deleteChat(chat, id, phrase);
    } finally {
        deletingChats = false;
    }
};

async function recordChatVisit(id) {
    if (!id || id === 'chats') return; // No conversation selected.

    const chatted = await GM.getValue(CHATTED_CACHE, []);
    if (!chatted.includes(id)) {
        await GM.setValue(CHATTED_CACHE, [...chatted, id]);
    }
}

const profileHandler = (() => {
    function navigateSlideshow(direction) {
        const slidesDiv = document.querySelector('.nBS-dW_slides');
        if (!slidesDiv) return document.querySelector('img.UpCcUG_profilePicture')?.click(); // open slideshow
        (slidesDiv.querySelector(`i[name="arrow_${direction}"]`))?.click();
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
        notification.className = 'custom-notification';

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
            'Escape': () => document.querySelector('.lpg_Kq_outsideContent')?.click(), // exit slideshow
        }[e.key]?.());
    }

    async function visit() {
        document.addEventListener('keydown', onProfileKeydown);
    }

    function cleanup() {
        lastHidePress = -Infinity;
        document.removeEventListener('keydown', onProfileKeydown);
        document.querySelectorAll('.custom-notification')?.forEach(el => el.remove());
    }

    return { visit, cleanup };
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
        for (const el of document.querySelectorAll('[data-tes-color]')) {
            el.style.backgroundColor = showColors ? el.dataset.tesColor : '';
        }
    });

    let gTagHidden = { 'm': true, 'f': false };
    unsafeWindow.toggleShowProfilesByGTag = (g) => { // g: 'm' | 'f'
        const gprofs = [...document.querySelectorAll('.L6PQWG_thumbnail')].filter(el => el.gTag == g);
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

    let maleProbThreshold = 0.8;
    function addThresholdBox() {
        const thresholdBox = document.createElement("label");
        thresholdBox.textContent = 'maleProb cutoff: ';
        thresholdBox.style.cssText = 'position:fixed; bottom:200px; left:10px; z-index:10000; padding:10px;';

        const input = Object.assign(document.createElement("input"), { type: "number", min: 0, max: 1, step: 0.01, value: maleProbThreshold });
        thresholdBox.appendChild(input);
        document.body.appendChild(thresholdBox);

        input.addEventListener('change', () => {
            input.value = Math.min(1, Math.max(0, parseFloat(input.value) || 0));
            maleProbThreshold = input.value;
            console.log(input.value);
        });
    }

    function addOpenAllVisibleProfilesButton() {
        const btn = document.createElement('button');
        btn.id = 'openAllVisibleProfiles';
        btn.textContent = 'open all';
        btn.style.cssText = 'position:fixed; bottom:60px; left:10px; z-index:10000; padding:10px;';

        btn.addEventListener('click', () => {
            btn.blur(); // Don't let Space reopen the batch when returning to listings.
            document.querySelectorAll(profilesSelector).forEach(el => window.open(el.href, '_blank'));
        });

        document.body.appendChild(btn);
    } 

    function addBatchHideButton() {
        const btn = document.createElement('button');
        btn.id = 'batchHide';
        btn.textContent = 'batch hide';
        btn.style.cssText = 'position:fixed; bottom:10px; left:10px; z-index:10000; padding:10px;';

        btn.addEventListener('click', async () => {
            const hidelist = new Set(await GM.getValue(HIDELIST, []));

            selectedForBatchHide.forEach(el => {
                hidelist.add(el.id);
                el.style.display = 'none';
                el.gStyled = false;
            });

            await GM.setValue(HIDELIST, [...hidelist]);
            selectedForBatchHide.clear();
        });

        document.body.appendChild(btn);
    }

    const selectedForBatchHide = new Set();
    function onGridClick(e) {
        if (!e.altKey) return;
        const el = e.target.closest(profilesSelector);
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

    const profilesSelector = '.L6PQWG_thumbnail'+
                    ':not(.L6PQWG_skeleton)' + 
                    ':not([style*="display: none"])';


    let activeVisit;
    let modelsReady;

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
        document.querySelector('.ZTDuoa_HighlightedProfileBanner, .YZDwsa_highlightedProfilesBanner')?.style.setProperty('display', 'none');

        const hidden = new Set(await GM.getValue(HIDELIST, []));
        const chatted = new Set(await GM.getValue(CHATTED_CACHE, []));
        const photoCache = await GM.getValue(PHOTO_GENDER_CACHE_KEY, {});
        if (visit !== activeVisit) return;

        let changed = false;
        const profiles = [...visit.grid.querySelectorAll(profilesSelector)];
        await Promise.all(profiles.map(async el => {
            const id = el.id;
            if (!id || visit.filtered.get(el) === id) return;
            if (hidden.has(id) || chatted.has(id)) {
                el.style.display = 'none';
                return;
            }

            const img = el.querySelector('div img');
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
        if (visit.canClassify === undefined) return setStatus('busy', 'Loading photo models');
        if (!visit.canClassify) return setStatus('error', 'Photo models unavailable');
        const cards = [...document.querySelectorAll(profilesSelector)];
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
            const grid = document.querySelector('.YZDwsa_grid');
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
        activeVisit.page.disconnect();
        activeVisit.cards.disconnect();
        activeVisit.grid?.removeEventListener('click', onGridClick, true);
        activeVisit = null;
        document.getElementById('batchHide')?.remove();
        document.getElementById('openAllVisibleProfiles')?.remove();
        for (const el of selectedForBatchHide) el.style.outline = '';
        selectedForBatchHide.clear();
    }

    return { visit, cleanup };
})();

function encodeUserId(userId) { return encodeURIComponent(btoa(userId)); } // numerical -> string found in profile URLs
function decodeUserId(userId) { return atob(decodeURIComponent(userId)); } // string found in profile URLs -> numerical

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

async function handlePathChange(path) {
    console.log(`path is ${path}`);

    const listings = ['/', '/en', '/community', '/community/near'].includes(path);
    statusDot.style.bottom = listings ? '120px' : '12px';
    setStatus('ready', 'Script running');
    listingsHandler.cleanup();
    profileHandler.cleanup();

    if (path.includes('/chats')) return recordChatVisit(path.split('/').pop());
    if (listings) return listingsHandler.visit();
    if (path.includes('/community')) return profileHandler.visit(path.split('/').pop());
}

if (typeof navigation !== 'undefined') {
    navigation.addEventListener('navigate', (event) => handlePathChange(new URL(event.destination.url).pathname));
    handlePathChange(location.pathname);
} else { // fallback for browsers that don't support Navigation API, e.g. Firefox
    let lastPath;
    setInterval(() => {
      if (location.pathname !== lastPath) handlePathChange(lastPath = location.pathname);
    }, 50);
}

GM_registerMenuCommand('Download Tandem backup', async () => {
    let chatCount;
    try {
        const data = GM_getValues(GM_listValues());
        chatCount = data[CHATTED_CACHE]?.length ?? 0;
        data[LAST_BACKUP_CHATCACHE_SIZE] = chatCount;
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
        document.getElementById('backup-reminder')?.remove();
    } catch (err) {
        console.error('[Tandem Extras] Could not reset the backup reminder', err);
        alert('Download started, but the backup reminder could not be reset.');
    }
});
