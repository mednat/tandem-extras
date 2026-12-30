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

const BLOCKED_LIST = 'blockedList';
const FOLLOWING_LIST = 'followingList';
const CHATTED_CACHE = 'chattedCache';
const HIDELIST = 'profileBlocklist'; //TODO: update GM storage varname
const PHOTO_GENDER_CACHE_KEY = 'photoGenderCache';

const LAST_BACKUP_CHATCACHE_SIZE = 'lastBackupChattedCacheSize';
const BACKUP_CHATCACHE_SIZE_INTERVAL = 200;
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

const handleDoubleKeypress = (() => {
    const keyPresses = new Map();
    return (key, action) => (Date.now() - keyPresses.get(key) < 250) ? action() : keyPresses.set(key, Date.now());
})();

async function waitForElement(selector, documentScope = document.body, timeout = 5000) {
    return new Promise((resolve, reject) => {
        const observer = new MutationObserver(() => {
            const element = documentScope.querySelector(selector);
            if (element) { observer.disconnect(); resolve(element); }
        });
        observer.observe(documentScope, { childList: true, subtree: true });
        setTimeout(() => (observer.disconnect(), reject(`timeout waiting for element ${selector}`)), timeout);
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

const chatsHandler = (() => {
    function getActiveChatId() { //TODO: move to top level, not specific to chatsHandler (e.g. see toggleHidelistInclusion)
        const id = location.pathname.split('/').pop();
        if (!id) return console.error('no profile id found in chat path');
        if (id === 'chats') return console.error('no active chat selected');

        return id;
    }

    function navigateChats(direction) {
        const chats = [...document.querySelectorAll('.Uh2fna_Conversation')];
        chats[(direction + chats.findIndex(c => c.classList.contains('Uh2fna_active')))]?.click();
    }

    async function deleteChat(chat) {
        const deleteButton = chat.querySelector('button.Uh2fna_DeleteButton');
        deleteButton.click();
        console.debug('clicked deletebutton');
        (await waitForElement('i[name="delete"]', deleteButton)).click();// try class 0AFkGa_popover if breaks
        console.debug('found popover');
        (await waitForElement('button.D-2Qra_warning')).click();
        console.debug('clicked confirm delete');
        
    }

    unsafeWindow.deleteChatsWithString = async (s) => {
        for (const chat of document.querySelectorAll('.Uh2fna_Conversation')) {
            if (chat.querySelector('.XX3yqG_conversationPreview p')?.textContent.includes(s)) await deleteChat(chat);
        }
    };
    function deleteActiveChat() {
        const chatToDelete = document.getElementById('conversation_'+getActiveChatId())
        chatToSelect_id = chatToDelete.nextElementSibling?.id || chatToDelete.previousElementSibling?.id;
        deleteChat(chatToDelete);
    }

    function onChatKeydown(e) {
        if (e.target.tagName === 'TEXTAREA') return;
        ({
            'j': () => navigateChats(1), //down
            'k': () => navigateChats(-1), //up
            'D': () => handleDoubleKeypress('D', deleteActiveChat),
        }[e.key]?.());
    }

    let chatToSelect_id;
    let chattedCache;
    async function visit(id) {
        if (chatToSelect_id) {
            const chatToSelect = document.getElementById(chatToSelect_id)?.querySelector('a');
            chatToSelect_id = null;
            return chatToSelect?.click();
        }

        document.addEventListener('keydown', onChatKeydown);
        HTMLElement.prototype.focus = () => {}; // Disable auto-focus chat input to allow for kbd-navigate chatlist

        chattedCache = chattedCache || new Set(await GM.getValue(CHATTED_CACHE, [])); // don't keep reloading when navigating chatlist
        if (!chattedCache.has(id)) {
            console.debug(`saving ${id} to chattedCache...`);
            chattedCache = new Set(await GM.getValue(CHATTED_CACHE, [])); // handle multiple tabs
            GM.setValue(CHATTED_CACHE, [...chattedCache.add(id)]);
        }
    }

    function cleanup() { document.removeEventListener('keydown', onChatKeydown); }

    return { visit, cleanup };
})();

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

    async function toggleHidelistInclusion(fromBlock) {
        const hidelist = new Set(await GM.getValue(HIDELIST, []));

        const id = location.pathname.split('/').pop();
        console.debug('profile ID to toggle hiding is: ', id);

        const deleted = hidelist.delete(id);
        await GM.setValue(HIDELIST, [...(deleted ? hidelist : hidelist.add(id))]);
        if (!fromBlock) createAlertBanner(`Profile ${id} ${deleted ? 'removed from' : 'added to'} hidelist.`, deleted ? 'rgb(55, 255, 142)' : 'rgb(255, 55, 112)');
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

    async function getGenderByPhotoAndCache(img, id, photoGenderCache) {
        if (id in photoGenderCache) return photoGenderCache[id];
        if (!img) return console.debug(`no img created for ${id}`);

        try {
            const faceGender = await getGenderByPhoto(img);
            if (!faceGender) return console.debug(`no faceapi gender result for ID ${id}`);

            console.debug(`face-api result for id ${id}: ${faceGender} male probability`);
            return photoGenderCache[id] = faceGender;
        } catch (err) { console.error(`error getting face gender for id ${id}`, err); }
    }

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
                if (g == 'm') el.style.backgroundColor = 'rgba(174, 144, 82, 0.79)';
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
    function addBatchHideSelectListener(el) {
        el.addEventListener('click', (e) => {
            if (e.altKey) {
                if (selectedForBatchHide.has(el)) {
                    selectedForBatchHide.delete(el);
                    el.style.outline = '';
                } else {
                    selectedForBatchHide.add(el);
                    el.style.outline = '2px solid blue';
                }
                
                e.preventDefault();
                e.stopPropagation();
            }
        });
    }

    const profilesSelector = '.L6PQWG_thumbnail'+
                    ':not(.L6PQWG_skeleton)' + 
                    ':not([style*="display: none"])';


    const alreadyFilteredCache = new Set();
    let filterProfilesExecution = Promise.resolve();
    async function filterProfiles() { filterProfilesExecution = (async () => {
        await filterProfilesExecution;
        console.log('filterProfiles executing');

        // hide 'highlighted profiles'
        document.querySelector('.ZTDuoa_HighlightedProfileBanner, .YZDwsa_highlightedProfilesBanner')?.style.setProperty('display','none'); 
        try {
            const hidelist = new Set(await GM.getValue(HIDELIST, []));
            const chattedCache = new Set(await GM.getValue(CHATTED_CACHE, []));
            const photoGenderCache = await GM.getValue(PHOTO_GENDER_CACHE_KEY, {});

            const profiles =[...document.querySelectorAll(profilesSelector)];
            
            console.debug('profiles found: ', profiles);

            await Promise.all(profiles.map(async (el) => {
                    try {
                        const id = el.id;
                        const {src: imgSrc , alt: name} = el.querySelector('div img');
                        if (!id || !imgSrc || !name) return console.error(`bad regular-profile element; id: ${id}, name: ${name}, imgSrc: ${imgSrc}`, el);

                        if (alreadyFilteredCache.has(id) || !alreadyFilteredCache.add(id)) return;

                        try {
                            addBatchHideSelectListener(el);
                        } catch (err) { console.error(`error adding batchhideselectlistener for ${id}`, err); }

                        let img;
                        try {
                            img = await loadImage(imgSrc);
                        } catch (err) { console.error(err); }

                        if (hidelist.has(id) || chattedCache.has(id)) {
                            el.style.display = 'none';
                        } else {
                            const nameMP = getGenderByName(name);
                            const faceMP = await getGenderByPhotoAndCache(img, id, photoGenderCache)
                            Object.assign(el.style, getStyleForGender(nameMP, faceMP, maleProbThreshold));
                            el.gTag = (el.style.display == 'none') ? 'm': 'f'; // TODO: cleanly separate display logic from gender determination logic
                            Object.assign(el.dataset, { nameMP: String(nameMP), faceMP: String(faceMP) });
                        }
                    } catch (err) { console.error(`filterProfiles error for ${el.id}`, err); }
                })
            );
            
            GM.setValue(PHOTO_GENDER_CACHE_KEY, photoGenderCache);
        } catch (err) { console.error('filterProfiles error',err); }
    })();}

    let faceapiModelsLoading = false;
    const profileListingsObserver = new MutationObserver(filterProfiles);
    async function visit() {
        // Backups must never delay listings or keyboard shortcuts.
        void saveFollowingAndBlockedLists();

        if (!firstNameMaleProbs) console.error('First-name male-probabilities not loaded!');

        if (!faceapiModelsLoading) {
            faceapiModelsLoading = true;
            await faceapi.nets.ssdMobilenetv1.loadFromUri(FACEAPI_MODELS_URL); // Face detection
            await faceapi.nets.ageGenderNet.loadFromUri(FACEAPI_MODELS_URL);   // Gender detection
            console.log('face-api models loaded!');
        }
        if (!faceapi.nets.ssdMobilenetv1.isLoaded || !faceapi.nets.ageGenderNet.isLoaded) return;

        const waitForListings = new MutationObserver(async () => {
            const listingsGrid = document.querySelector('.YZDwsa_grid');
            if (listingsGrid) {
                console.debug('found listingsGrid')
                waitForListings.disconnect();
                profileListingsObserver.observe(listingsGrid, { childList: true });
                filterProfiles();
                addBatchHideButton();
                addOpenAllVisibleProfilesButton();
            }
        });
        waitForListings.observe(document.body, { childList: true, subtree: true });

        const chattedCacheSize = (await GM.getValue(CHATTED_CACHE, [])).length;
        const chattedCacheLastBkp = (await GM.getValue(LAST_BACKUP_CHATCACHE_SIZE, 0)) 
        console.debug(`chattedCache size is: ${chattedCacheSize}; last backup at: ${chattedCacheLastBkp}`);
        if ((delta = chattedCacheSize - chattedCacheLastBkp) > BACKUP_CHATCACHE_SIZE_INTERVAL)
            showBackupReminder(delta);
    }

    function cleanup() {
        profileListingsObserver.disconnect();
        filterProfilesExecution = Promise.resolve();
        alreadyFilteredCache.clear();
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

async function handlePathChange(path) {
    console.log(`path is ${path}`);

    [listingsHandler, profileHandler, chatsHandler].forEach(h => h.cleanup());

    if (path.includes('/chats')) return chatsHandler.visit(path.split('/').pop());
    if (path === '/' || path === '/en' || path === '/community' || path === '/community/near') return listingsHandler.visit();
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

GM_registerMenuCommand('Download Tandem backup', () => {
    try {
        const data = GM_getValues(GM_listValues());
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
    }
});
