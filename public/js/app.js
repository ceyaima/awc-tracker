import {
  fetchCurrentUser,
  loginUser,
  registerUser,
  logoutUser,
  syncUserDataToDb,
  updateDisplayBadgeInDb
} from './storage.js';
import { extractThreadId, getAniListUrl } from './helpers.js';
import {
  fetchAniListCompleted,
  fetchAniListAllAnime,
  searchAniListMedia,
  searchAniListAnime,
  fetchAwcProfile,
  parseAwcChallengerHtml,
  fetchDbInitData
} from './api.js';
import {
  getCardCategory,
  getCardMediaType,
  getBadgeMediaType,
  isSeasonalCard,
  isMonthlyCard,
  isHighPriorityCard,
  isTimeLimitedCard,
  isGenreCard,
  isClassicCard,
  isCardEditable,
  shouldShowCountPill,
  calculateAniListStat
} from './challenges.js';

const { createApp, ref, computed, onMounted, onBeforeUnmount } = Vue;

createApp({
  setup() {
    const isDbLoading = ref(true);
    const dbError = ref(null);
    const challengesData = ref({});
    const badgesData = ref({});

    // User Accounts State (Authenticated via Passport.js + MongoDB)
    const currentUser = ref('');
    const showAuthModal = ref(false);
    const authMode = ref('login'); // 'login' | 'register'
    const authLoading = ref(false);
    const authForm = ref({ username: '', password: '' });
    const authError = ref('');

    const activeTab = ref('display');
    const searchQuery = ref('');

    // Sorting State
    const sortBy = ref('default'); // 'default', 'name', 'category', 'todos'

    // Master Filter Popover & Searchable Dropdowns
    const showMasterFilterMenu = ref(false);
    const selectedMediaTypeFilter = ref('all');
    const selectedCategoryFilter = ref('all');
    const selectedStatusFilter = ref('all');
    const filterHasTodos = ref(false);

    const openDropdown = ref('');
    const toggleFilterDropdown = (name) => {
      openDropdown.value = openDropdown.value === name ? '' : name;
    };

    const mediaFilterSearch = ref('');
    const statusFilterSearch = ref('');
    const categoryFilterSearch = ref('');

    const filteredMediaOptions = computed(() => {
      const options = ['all', 'anime', 'manga'];
      if (!mediaFilterSearch.value.trim()) return options;
      const q = mediaFilterSearch.value.toLowerCase().trim();
      return options.filter(o => o.includes(q));
    });

    const trackStatusOptions = ['all', 'reviewing', 'in progress', 'construction', 'planning'];

    const filteredStatusOptions = computed(() => {
      if (!statusFilterSearch.value.trim()) return trackStatusOptions;
      const q = statusFilterSearch.value.toLowerCase().trim();
      return trackStatusOptions.filter(st => st.includes(q));
    });

    const filteredCategoryOptions = computed(() => {
      const cats = availableCategories.value;
      if (!categoryFilterSearch.value.trim()) return cats;
      const q = categoryFilterSearch.value.toLowerCase().trim();
      return cats.filter(c => c.toLowerCase().includes(q));
    });

    const isAnyFilterActive = computed(() => {
      return selectedMediaTypeFilter.value !== 'all' || 
             selectedCategoryFilter.value !== 'all' || 
             selectedStatusFilter.value !== 'all' ||
             filterHasTodos.value ||
             searchQuery.value.trim().length > 0;
    });

    const toggleMasterFilterMenu = () => {
      contextMenu.value.visible = false;
      linkContextMenu.value.visible = false;
      showMasterFilterMenu.value = !showMasterFilterMenu.value;
      if (!showMasterFilterMenu.value) openDropdown.value = '';
    };

    const applyFilters = () => {
      showMasterFilterMenu.value = false;
      openDropdown.value = '';
    };

    // Toast Notification State
    const toastMessage = ref('');
    let toastTimer = null;
    const showToast = (msg, duration = 3000) => {
      toastMessage.value = msg;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toastMessage.value = '';
      }, duration);
    };

    // Retention Notice Modal (for Upgrade / Multi / Tier challenges where card stays on track page)
    const retentionNotice = ref({
      visible: false,
      title: '',
      message: '',
      badgeTitle: '',
      badgeImg: ''
    });

    const showRetentionPopup = (title, message, badgeTitle = '', badgeImg = '') => {
      retentionNotice.value = {
        visible: true,
        title,
        message,
        badgeTitle,
        badgeImg
      };
      showToast('✓ Badge added to Display Archive!');
    };

    // Notepad Multi-Notes State
    const showNotepadDrawer = ref(false);
    const notesList = ref([
      { id: 'note-1', title: 'Note 1', content: '' }
    ]);
    const activeNoteId = ref('note-1');

    const activeNote = computed(() => {
      return notesList.value.find(n => n.id === activeNoteId.value) || notesList.value[0] || { id: 'note-1', title: 'Note 1', content: '' };
    });

    const toggleNotepad = () => {
      showNotepadDrawer.value = !showNotepadDrawer.value;
    };

    const notepadWordCount = computed(() => {
      const text = (activeNote.value?.content || '').trim();
      if (!text) return 0;
      return text.split(/\s+/).filter(Boolean).length;
    });

    const createNewNote = () => {
      const newNum = notesList.value.length + 1;
      const newNote = {
        id: 'note-' + Date.now() + '-' + Math.random().toString(36).substr(2, 4),
        title: `Note ${newNum}`,
        content: ''
      };
      notesList.value.push(newNote);
      activeNoteId.value = newNote.id;
      saveNotepad();
      showToast(`Created ${newNote.title}`);
    };

    const deleteNote = (noteId) => {
      if (notesList.value.length <= 1) return;
      const targetNote = notesList.value.find(n => n.id === noteId);
      if (!confirm(`Delete "${targetNote?.title || 'Note'}"?`)) return;
      notesList.value = notesList.value.filter(n => n.id !== noteId);
      if (activeNoteId.value === noteId) {
        activeNoteId.value = notesList.value[0].id;
      }
      saveNotepad();
    };

    const copyNoteContent = async (note) => {
      const targetNote = note || activeNote.value;
      const content = targetNote?.content || '';
      if (!content) {
        showToast('Note is empty.');
        return;
      }
      try {
        await navigator.clipboard.writeText(content);
        showToast(`Copied "${targetNote?.title || 'Note'}"!`);
      } catch (e) {
        const input = document.createElement('textarea');
        input.value = content;
        document.body.appendChild(input);
        input.select();
        document.execCommand('copy');
        document.body.removeChild(input);
        showToast(`Copied "${targetNote?.title || 'Note'}"!`);
      }
    };

    const copyActiveNote = () => {
      copyNoteContent(activeNote.value);
    };

    const copyNotepadText = copyActiveNote;

    const clearActiveNote = () => {
      if (confirm(`Clear all text from "${activeNote.value?.title || 'this note'}"?`)) {
        if (activeNote.value) {
          activeNote.value.content = '';
          saveNotepad();
        }
      }
    };

    const clearNotepadText = clearActiveNote;

    let notepadSyncTimer = null;
    const saveNotepad = () => {
      if (!currentUser.value) return;
      clearTimeout(notepadSyncTimer);
      notepadSyncTimer = setTimeout(() => {
        persistState();
      }, 450);
    };

    // Notepad Date-Retrieve (ported from date-retrieve-old.py)
    const DATE_RETRIEVE_SYMBOLS = ['☑', '☒', '✱'];
    const DATE_RETRIEVE_WHEN_EMPTY = '2024-01-14';
    const DATE_RETRIEVE_LINE_RE = /^(Start:\s+)(\S+)(\s+Finish:\s+)(\S+)(.*)$/;
    const isRetrievingDates = ref(false);

    const isDateRetrieveHeaderLine = (line) => {
      if (typeof line !== 'string' || line.length <= 2) return false;
      return line[2] === ')';
    };

    const hasValidDateRetrieveBlock = (text) => {
      if (typeof text !== 'string' || !text.trim()) return false;
      const lines = text.replace(/\r\n/g, '\n').split('\n');
      for (let i = 0; i < lines.length - 2; i++) {
        if (isDateRetrieveHeaderLine(lines[i])) {
          const animeLine = (lines[i + 1] || '').trim();
          const dateLine = lines[i + 2] || '';
          if (animeLine.length > 0 && DATE_RETRIEVE_LINE_RE.test(dateLine)) {
            return true;
          }
        }
      }
      return false;
    };

    const canRunDateRetrieve = computed(() => {
      return hasValidDateRetrieveBlock(activeNote.value?.content || '');
    });

    const lookupAnimeDates = (animeInput, animeLine, idMap, titleMap) => {
      // Check full line (handles [Title](https://anilist.co/anime/12345)) and extracted input for AniList ID
      for (const candidate of [animeInput, animeLine]) {
        const idMatch = typeof candidate === 'string' && candidate.match(/anilist\.co\/anime\/(\d+)/i);
        if (idMatch) {
          const animeId = parseInt(idMatch[1], 10);
          if (idMap.has(animeId)) {
            return idMap.get(animeId);
          }
        }
      }
      const lookupTitle = String(animeInput || '').trim().toLowerCase();
      if (lookupTitle && titleMap.has(lookupTitle)) {
        return titleMap.get(lookupTitle);
      }
      return { start: null, end: null };
    };

    const runDateRetrieveOnNotepad = async () => {
      if (!activeNote.value || !canRunDateRetrieve.value || isRetrievingDates.value) return;
      const targetUser = (currentUser.value || '').trim();
      if (!targetUser) {
        showToast('! Log in with your AniList username first.', 3500);
        return;
      }

      isRetrievingDates.value = true;
      try {
        const { idMap, titleMap } = await fetchAniListAllAnime(targetUser);
        if (idMap.size === 0) {
          showToast(`! Could not retrieve AniList data for "${targetUser}".`, 4000);
          return;
        }

        const lines = (activeNote.value.content || '').replace(/\r\n/g, '\n').split('\n');
        const out = [];
        let checked = 0;
        let matched = 0;

        for (let i = 0; i < lines.length; i++) {
          const headerLine = lines[i];
          if (isDateRetrieveHeaderLine(headerLine) && i + 2 < lines.length && DATE_RETRIEVE_LINE_RE.test(lines[i + 2])) {
            checked++;
            let save = headerLine;
            const sym = save.length > 4 ? save[4] : '';
            const blankDate = sym === DATE_RETRIEVE_SYMBOLS[2] ? DATE_RETRIEVE_WHEN_EMPTY : 'YYYY-MM-DD';

            const animeLine = lines[i + 1];
            let currentAnime = animeLine.trim();
            if (animeLine.startsWith('[')) {
              const closeIdx = animeLine.indexOf(']');
              if (closeIdx > 1) currentAnime = animeLine.slice(1, closeIdx);
            }

            const found = lookupAnimeDates(currentAnime, animeLine, idMap, titleMap);
            let startDate = found?.start || null;
            let endDate = found?.end || null;
            if (startDate || endDate) matched++;

            if (!startDate) {
              startDate = endDate ? DATE_RETRIEVE_WHEN_EMPTY : blankDate;
            }
            if (!endDate) {
              endDate = 'YYYY-MM-DD';
            }

            if (sym === DATE_RETRIEVE_SYMBOLS[1] && endDate !== 'YYYY-MM-DD') {
              save = save.slice(0, 4) + DATE_RETRIEVE_SYMBOLS[0] + save.slice(5);
            }

            const oldDateLine = lines[i + 2];
            const dateMatch = oldDateLine.match(DATE_RETRIEVE_LINE_RE);
            const trailingText = dateMatch ? dateMatch[5] : '';
            const newDateLine = `Start: ${startDate} Finish: ${endDate}${trailingText}`;

            out.push(save, animeLine, newDateLine);
            i += 2;
            if (i + 1 < lines.length && lines[i + 1] === '') {
              out.push('');
              i += 1;
            }
          } else {
            out.push(headerLine);
          }
        }

        activeNote.value.content = out.join('\n');
        saveNotepad();
        showToast(`✓ Updated ${matched}/${checked} entries from AniList!`);
      } catch (err) {
        console.error('Date retrieve error:', err);
        showToast('! Failed to fetch AniList dates: ' + (err.message || 'error'), 4000);
      } finally {
        isRetrievingDates.value = false;
      }
    };

    // Floating tooltip for classic season cover titles (avoids clipping inside scrollbox)
    const seasonCoverTooltip = ref({ visible: false, text: '', x: 0, y: 0 });
    const showSeasonCoverTooltip = (event, title) => {
      if (!title) return;
      const el = event?.currentTarget;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const clampedX = Math.max(130, Math.min(window.innerWidth - 130, rect.left + rect.width / 2));
      const clampedY = Math.max(32, rect.top - 6);
      seasonCoverTooltip.value = {
        visible: true,
        text: title,
        x: clampedX,
        y: clampedY
      };
    };
    const hideSeasonCoverTooltip = () => {
      if (seasonCoverTooltip.value.visible) {
        seasonCoverTooltip.value.visible = false;
      }
    };

    // Toggleable Dummy Classic Challenge for the current year (UI preference only, never saved to MongoDB)
    const currentYear = new Date().getFullYear();
    const DUMMY_CLASSIC_LS_KEY = 'awc_show_current_year_classic';
    const showCurrentYearClassic = ref((() => {
      try {
        const raw = localStorage.getItem(DUMMY_CLASSIC_LS_KEY);
        return raw === null ? true : raw === 'true';
      } catch (e) {
        return true;
      }
    })());

    const toggleCurrentYearClassic = () => {
      showCurrentYearClassic.value = !showCurrentYearClassic.value;
      try {
        localStorage.setItem(DUMMY_CLASSIC_LS_KEY, String(showCurrentYearClassic.value));
      } catch (e) {}
      if (showCurrentYearClassic.value && currentUser.value && userAnimeList.value.length === 0) {
        fetchAniListCompletedData();
      }
    };

    const dummyClassicCard = computed(() => ({
      id: `dummy-classic-${currentYear}`,
      threadId: 'classic-preview',
      commentLink: 'https://anilist.co',
      title: `Classic ${currentYear}`,
      badgeImg: '',
      status: 'in progress',
      isReviewing: false,
      challengeType: 'preview',
      category: 'Classic',
      mediaType: 'anime',
      mode: '',
      cutOffDate: '',
      isDummyClassic: true
    }));

    const profile = ref({ place: '#---', rank: 'Rank', points: '0 pts' });
    const displayBadges = ref([]);
    const trackCards = ref([]);

    const todoList = ref([]);
    const showTodoListSidebar = ref(false);
    const todoViewMode = ref('challenge');
    const todoSortBy = ref('order'); // 'order', 'title', 'challenges'
    const todoMediaFilter = ref('all'); // 'all', 'anime', 'manga'

    const toggleTodoMediaFilter = () => {
      if (todoMediaFilter.value === 'all') todoMediaFilter.value = 'anime';
      else if (todoMediaFilter.value === 'anime') todoMediaFilter.value = 'manga';
      else todoMediaFilter.value = 'all';
    };

    const getChallengeLink = (groupOrTid) => {
      if (!groupOrTid) return '#';
      if (typeof groupOrTid === 'object') {
        if (groupOrTid.commentLink) return groupOrTid.commentLink;
        if (groupOrTid.cardId) {
          const card = trackCards.value.find(c => c.id === groupOrTid.cardId);
          if (card?.commentLink) return card.commentLink;
        }
        const tid = groupOrTid.threadId;
        if (tid) {
          const card = trackCards.value.find(c => String(c.threadId).trim() === String(tid).trim());
          if (card?.commentLink) return card.commentLink;
          return `https://anilist.co/forum/thread/${tid}`;
        }
        return '#';
      }
      const cleanId = String(groupOrTid).trim();
      const matched = trackCards.value.find(c => String(c.threadId).trim() === cleanId);
      if (matched?.commentLink) return matched.commentLink;
      return `https://anilist.co/forum/thread/${cleanId}`;
    };

    const showAddAnimeModal = ref(false);
    const addAnimeForm = ref({ cardId: '', threadId: '', animeTitle: '', coverImage: '', anilistId: null, mediaType: 'anime' });
    const animeSearchResults = ref([]);
    const addAnimeError = ref('');
    let searchDebounceTimer = null;

    const onAddAnimeCardChange = () => {
      const c = trackCards.value.find(card => card.id === addAnimeForm.value.cardId);
      if (c) {
        addAnimeForm.value.threadId = c.threadId;
      }
    };

    const currentTargetMediaType = computed(() => {
      const cid = addAnimeForm.value.cardId;
      const tid = addAnimeForm.value.threadId;
      const card = trackCards.value.find(c => c.id === cid) || trackCards.value.find(c => String(c.threadId).trim() === String(tid).trim());
      const cData = tid ? challengesData.value[String(tid).trim()] : null;
      return getCardMediaType(card, challengesData.value) || cData?.media || cData?.mediaType || 'anime';
    });

    const showEditBadgeModal = ref(false);
    const editingBadgeItem = ref(null);
    const editBadgeImageForm = ref({ title: '', imgSrc: '' });

    // AWC Profile Scraping Modal State
    const showAwcImportModal = ref(false);
    const awcImportUrl = ref('');
    const awcImportLoading = ref(false);
    const awcImportStatus = ref('');
    const awcImportIsError = ref(false);
    const showAwcHtmlFallback = ref(false);
    const awcHtmlInput = ref('');

    const userAnimeList = ref([]);
    const isFetchingAniList = ref(false);

    const showAddModal = ref(false);
    const newCommentInput = ref('');
    const inputError = ref('');

    const showMultiChoiceModal = ref(false);
    const multiChoiceImages = ref([]);
    const multiChoiceContext = ref(null);

    const showEditModal = ref(false);
    const editingCard = ref(null);
    const editCardForm = ref({ title: '', commentLink: '', mode: 'easy', cutOffDate: '' });

    const showDeleteModal = ref(false);
    const itemToDelete = ref(null);
    const deleteItemType = ref(null);

    const contextMenu = ref({ visible: false, x: 0, y: 0, targetItem: null, type: 'track' });
    const linkContextMenu = ref({ visible: false, x: 0, y: 0, url: '' });

    // Helper to look up challenge data regardless of String vs Number or Media type
    const getChallengeById = (id, media = null) => {
      if (!id) return null;
      const cleanId = String(id).trim();
      if (media && challengesData.value[`${String(media).toLowerCase()}:${cleanId}`]) {
        return challengesData.value[`${String(media).toLowerCase()}:${cleanId}`];
      }
      return challengesData.value[cleanId] || null;
    };

    const getBadgesById = (id, media = null) => {
      if (!id) return [];
      const cleanId = String(id).trim();
      if (media && badgesData.value[`${String(media).toLowerCase()}:${cleanId}`]) {
        return badgesData.value[`${String(media).toLowerCase()}:${cleanId}`];
      }
      return badgesData.value[cleanId] || [];
    };

    const openAddModal = () => {
      newCommentInput.value = '';
      inputError.value = '';
      showAddModal.value = true;
      Vue.nextTick(() => {
        setTimeout(() => {
          const el = document.getElementById('addCommentInput') || document.querySelector('.modal-window input.retro-input');
          if (el) {
            el.focus();
            el.select();
          }
        }, 40);
      });
    };

    const proceedAdd = () => {
      inputError.value = '';
      const url = newCommentInput.value.trim();
      const rawId = extractThreadId(url);

      if (!rawId) {
        inputError.value = 'URL format must contain /thread/{id}';
        return;
      }
      const threadId = String(rawId).trim();

      const challenge = getChallengeById(threadId) || {
        name: `Thread #${threadId}`,
        type: 'single',
        category: 'Other',
        mediaType: 'anime'
      };

      const badgeList = getBadgesById(threadId);
      const defaultImg = badgeList[0] || '';

      if (activeTab.value === 'display') {
        const isGenre = isGenreCard({ category: challenge.category, title: challenge.name }, challengesData.value);
        const isMonthly = isMonthlyCard({ category: challenge.category, title: challenge.name }, challengesData.value);

        if (badgeList.length > 1) {
          multiChoiceImages.value = badgeList;
          multiChoiceContext.value = {
            threadId,
            commentLink: url,
            challengeName: challenge.name,
            category: challenge.category || (isGenre ? 'Genre' : (isMonthly ? 'Monthly' : 'Other')),
            mediaType: challenge.mediaType || challenge.media || 'anime',
            sourceCardId: null,
            isGenre,
            isMonthly
          };
          showAddModal.value = false;
          showMultiChoiceModal.value = true;
          return;
        }

        displayBadges.value.unshift({
          id: 'display-' + Date.now(),
          threadId,
          commentLink: url,
          title: challenge.name,
          imgSrc: defaultImg,
          category: challenge.category || 'Other',
          mediaType: challenge.mediaType || challenge.media || 'anime'
        });
        persistState();
        showAddModal.value = false;
        return;
      } else {
        const isGenre = (challenge.category || '').toLowerCase() === 'genre';
        const newCard = {
          id: 'card-' + Date.now(),
          threadId,
          commentLink: url,
          title: challenge.name,
          badgeImg: defaultImg,
          status: 'planned',
          isReviewing: false,
          challengeType: challenge.type || 'single',
          category: challenge.category || 'Other',
          mediaType: challenge.mediaType || challenge.media || 'anime',
          mode: isGenre ? 'easy' : '',
          cutOffDate: ''
        };

        trackCards.value.unshift(newCard);
        if (isClassicCard(newCard, challengesData.value) || isSeasonalCard(newCard, challengesData.value) || isMonthlyCard(newCard, challengesData.value)) {
          fetchAniListCompletedData();
        }

        persistState();
        showAddModal.value = false;
      }
    };

    const availableCategories = computed(() => {
      const cats = new Set();
      const currentMedia = selectedMediaTypeFilter.value;

      Object.values(challengesData.value).forEach(c => {
        if (!c.category) return;
        const mt = c.mediaType || c.media || 'anime';
        if (currentMedia === 'all' || mt === currentMedia) cats.add(c.category);
      });

      trackCards.value.forEach(c => {
        const mt = getCardMediaType(c, challengesData.value);
        if (currentMedia === 'all' || mt === currentMedia) {
          if (c.category) cats.add(c.category);
        }
      });

      displayBadges.value.forEach(b => {
        const mt = getBadgeMediaType(b, challengesData.value);
        if (currentMedia === 'all' || mt === currentMedia) {
          if (b.category) cats.add(b.category);
        }
      });

      return ['all', ...Array.from(cats).sort((a, b) => a.localeCompare(b))];
    });

    const setMediaTypeFilter = (m) => {
      selectedMediaTypeFilter.value = m;
      if (!availableCategories.value.includes(selectedCategoryFilter.value)) {
        selectedCategoryFilter.value = 'all';
      }
    };

    const resetAllFilters = () => {
      selectedMediaTypeFilter.value = 'all';
      selectedCategoryFilter.value = 'all';
      selectedStatusFilter.value = 'all';
      filterHasTodos.value = false;
      searchQuery.value = '';
      mediaFilterSearch.value = '';
      statusFilterSearch.value = '';
      categoryFilterSearch.value = '';
      openDropdown.value = '';
    };

    const onMediaTypeChange = () => {
      if (!availableCategories.value.includes(selectedCategoryFilter.value)) {
        selectedCategoryFilter.value = 'all';
      }
    };

    const getAniListStat = (card) => {
      return calculateAniListStat(card, userAnimeList.value, challengesData.value);
    };

    const syncBadgesWithDb = () => {
      let changed = false;

      trackCards.value.forEach(card => {
        const tid = String(card.threadId || '').trim();
        const challenge = getChallengeById(tid, card.mediaType);

        if (challenge) {
          if ((!card.title || card.title.startsWith('Thread #')) && challenge.name) {
            card.title = challenge.name;
            changed = true;
          }
          if ((!card.category || card.category.toLowerCase() === 'other') && challenge.category) {
            card.category = challenge.category;
            changed = true;
          }
          if (challenge.type && (!card.challengeType || card.challengeType === 'single')) {
            card.challengeType = challenge.type;
            changed = true;
          }
          if (challenge.media || challenge.mediaType) {
            card.mediaType = challenge.media || challenge.mediaType;
            changed = true;
          }
        }

        const bList = getBadgesById(tid, card.mediaType);
        if (bList && bList.length > 0) {
          let expectedImg = bList[0];
          if (isGenreCard(card, challengesData.value)) {
            const modeIndexMap = { easy: 0, normal: 1, hard: 2, mastery: 3 };
            const idx = modeIndexMap[card.mode || 'easy'] ?? 0;
            expectedImg = bList[idx] || bList[0];
          }
          if (!card.badgeImg || card.badgeImg === 'N/A' || (!bList.includes(card.badgeImg) && bList.length === 1)) {
            card.badgeImg = expectedImg;
            changed = true;
          }
        }
      });

      displayBadges.value.forEach(badge => {
        const tid = String(badge.threadId || '').trim();
        if (tid === '67067') return;

        const bList = getBadgesById(tid, badge.mediaType);
        if (bList && bList.length > 0) {
          const tLower = (badge.title || '').toLowerCase();
          const isGenre = isGenreCard(badge, challengesData.value);
          const isMonthly = isMonthlyCard(badge, challengesData.value);

          if (isGenre) {
            // Genre mode mapping:
            // easy mode: 1st image link
            // normal mode: 2nd image link
            // hard mode: 3rd image link
            // mastery: 4th image link
            let idx = 0;
            if (tLower.includes('mastery')) idx = 3;
            else if (tLower.includes('hard')) idx = 2;
            else if (tLower.includes('normal')) idx = 1;
            else idx = 0;
            const expectedImg = bList[idx] || bList[0];
            if (badge.imgSrc !== expectedImg) {
              badge.imgSrc = expectedImg;
              changed = true;
            }
          } else if (isMonthly) {
            // Monthly mode mapping:
            // easy mode: 1st image link
            // hard mode: 2nd image link
            const idx = tLower.includes('hard') ? 1 : 0;
            const expectedImg = bList[idx] || bList[0];
            if (badge.imgSrc !== expectedImg) {
              badge.imgSrc = expectedImg;
              changed = true;
            }
          } else {
            // For other challenges, preserve user choice if already set
            if (!badge.imgSrc) {
              badge.imgSrc = bList[0];
              changed = true;
            }
          }
        }
      });

      if (changed) persistState();
    };

    const syncBadgesWithJson = syncBadgesWithDb;

    const persistState = async () => {
      if (!currentUser.value) return;
      try {
        await syncUserDataToDb({
          profile: profile.value,
          display: displayBadges.value,
          track: trackCards.value,
          todoList: todoList.value,
          notes: notesList.value,
          activeNoteId: activeNoteId.value
        });
      } catch (err) {
        console.error('MongoDB auto-sync failed:', err);
        if (err && err.status === 401) {
          currentUser.value = '';
          showAuthModal.value = true;
          authError.value = 'Your session expired. Please log in again.';
        } else {
          showToast('! Sync failed: ' + (err.message || 'MongoDB unavailable'), 4000);
        }
      }
    };

    const applyUserBundle = (uData) => {
      const data = uData || {};
      profile.value = data.profile || { place: '#---', rank: 'Rank', points: '0 pts' };
      displayBadges.value = Array.isArray(data.display) ? data.display : [];
      trackCards.value = Array.isArray(data.track) ? data.track : [];
      todoList.value = Array.isArray(data.todoList) ? data.todoList : [];

      if (Array.isArray(data.notes) && data.notes.length > 0) {
        notesList.value = data.notes;
      } else {
        notesList.value = [{ id: 'note-1', title: 'Note 1', content: '' }];
      }

      if (data.activeNoteId && notesList.value.some(n => n.id === data.activeNoteId)) {
        activeNoteId.value = data.activeNoteId;
      } else {
        activeNoteId.value = notesList.value[0].id;
      }

      trackCards.value.forEach(card => {
        const count = getCardTodoList(card).length;
        if (count > 0) card.hadTodos = true;
      });
    };

    const clearLocalUserState = () => {
      currentUser.value = '';
      profile.value = { place: '#---', rank: 'Rank', points: '0 pts' };
      displayBadges.value = [];
      trackCards.value = [];
      todoList.value = [];
      notesList.value = [{ id: 'note-1', title: 'Note 1', content: '' }];
      activeNoteId.value = 'note-1';
      userAnimeList.value = [];
    };

    const loadUserData = async (username, uData = null) => {
      currentUser.value = username;
      if (uData) {
        applyUserBundle(uData);
      }

      userAnimeList.value = [];
      syncBadgesWithJson();

      const awcStats = await fetchAwcProfile(username);
      if (awcStats) {
        let profileUpdated = false;
        if (awcStats.place && awcStats.place !== '#---' && awcStats.place !== '#1' && profile.value.place !== awcStats.place) {
          profile.value.place = awcStats.place;
          profileUpdated = true;
        } else if (awcStats.place && (!profile.value.place || profile.value.place === '#---')) {
          profile.value.place = awcStats.place;
          profileUpdated = true;
        }
        if (awcStats.rank && profile.value.rank !== awcStats.rank) {
          profile.value.rank = awcStats.rank;
          profileUpdated = true;
        }
        if (awcStats.points && profile.value.points !== awcStats.points) {
          profile.value.points = awcStats.points;
          profileUpdated = true;
        }
        if (profileUpdated) persistState();
      }

      fetchAniListCompletedData();
    };

    const fetchAniListCompletedData = async () => {
      if (!currentUser.value || isFetchingAniList.value) return;
      isFetchingAniList.value = true;
      try {
        userAnimeList.value = await fetchAniListCompleted(currentUser.value);
      } catch (e) {
        console.error(e);
      } finally {
        isFetchingAniList.value = false;
      }
    };

    const handleAuthSubmit = async () => {
      authError.value = '';
      const u = authForm.value.username.trim();
      const p = authForm.value.password;
      if (!u || !p) {
        authError.value = 'Please provide both username and password.';
        return;
      }
      if (authMode.value === 'register' && p.length < 6) {
        authError.value = 'Password must be at least 6 characters.';
        return;
      }

      authLoading.value = true;
      try {
        const result = authMode.value === 'register'
          ? await registerUser(u, p)
          : await loginUser(u, p);

        if (result && result.user) {
          showAuthModal.value = false;
          authForm.value = { username: '', password: '' };
          await loadUserData(result.user.username, result.data);
          showToast(authMode.value === 'register'
            ? `✓ Account created & synced as ${result.user.username}`
            : `✓ Signed in as ${result.user.username}`);
        }
      } catch (err) {
        authError.value = err.message || 'Authentication failed.';
      } finally {
        authLoading.value = false;
      }
    };

    const openAuthModal = (mode = 'login') => {
      authError.value = '';
      authMode.value = mode === 'register' ? 'register' : 'login';
      authForm.value = { username: currentUser.value || '', password: '' };
      showAuthModal.value = true;
    };

    const handleLogout = async () => {
      try {
        await logoutUser();
      } catch (err) {
        console.warn('Logout warning:', err.message);
      }
      clearTimeout(notepadSyncTimer);
      clearLocalUserState();
      authMode.value = 'login';
      authError.value = '';
      authForm.value = { username: '', password: '' };
      showAuthModal.value = true;
      showToast('Signed out.');
    };

    const handleImportJsonFile = (event) => {
      const file = event.target.files?.[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = async (e) => {
        try {
          const data = JSON.parse(e.target.result);
          if (!data || typeof data !== 'object' || Array.isArray(data)) {
            throw new Error('Backup file must contain a JSON object.');
          }
          if (data.profile && typeof data.profile === 'object' && !Array.isArray(data.profile)) {
            profile.value = data.profile;
          }
          if (Array.isArray(data.display)) displayBadges.value = data.display;
          if (Array.isArray(data.track)) trackCards.value = data.track;
          if (Array.isArray(data.todoList)) todoList.value = data.todoList;
          if (Array.isArray(data.notes) && data.notes.length > 0) {
            notesList.value = data.notes;
            activeNoteId.value = data.activeNoteId || data.notes[0].id;
          }

          syncBadgesWithJson();
          await persistState();
          showToast('Data successfully imported & synced.');
        } catch (err) {
          showToast('! Could not parse JSON backup: ' + err.message, 4000);
        }
      };
      reader.readAsText(file);
      event.target.value = '';
    };

    const openAwcImportModal = () => {
      awcImportUrl.value = `https://awc.moe/challenger/${currentUser.value || 'croixph'}`;
      awcImportStatus.value = '';
      awcImportIsError.value = false;
      showAwcHtmlFallback.value = false;
      awcHtmlInput.value = '';
      showAwcImportModal.value = true;
    };

    const handleAwcImport = async () => {
      awcImportStatus.value = '';
      awcImportIsError.value = false;

      let htmlContent = awcHtmlInput.value.trim();
      if (!htmlContent) {
        awcImportLoading.value = true;
        const target = awcImportUrl.value.trim();

        // 1. Try server proxy first to bypass CORS
        const userMatch = target.match(/challenger\/([^/?#]+)/i);
        if (userMatch) {
          try {
            const srvRes = await fetch(`/api/awc-challenger/${encodeURIComponent(userMatch[1])}`);
            if (srvRes.ok) {
              const text = await srvRes.text();
              if (text && text.length > 200) {
                htmlContent = text;
              }
            }
          } catch (e) {
            console.warn('Server AWC challenger proxy fallback:', e);
          }
        }

        if (!htmlContent) {
          const proxies = [
            target,
            `https://corsproxy.io/?${encodeURIComponent(target)}`,
            `https://api.allorigins.win/raw?url=${encodeURIComponent(target)}`
          ];
          for (const url of proxies) {
            try {
              const res = await fetch(url);
              if (res.ok) {
                const text = await res.text();
                if (text && text.length > 200) {
                  htmlContent = text;
                  break;
                }
              }
            } catch (e) {}
          }
        }
        awcImportLoading.value = false;
      }

      if (!htmlContent) {
        awcImportIsError.value = true;
        awcImportStatus.value = '! Blocked by CORS. View page source on AWC and paste HTML below:';
        showAwcHtmlFallback.value = true;
        return;
      }

      const { importedList, profile: newProf } = parseAwcChallengerHtml(htmlContent, challengesData.value, badgesData.value);
      if (importedList.length === 0) {
        awcImportIsError.value = true;
        awcImportStatus.value = '! No badges could be parsed. Paste the page HTML below:';
        showAwcHtmlFallback.value = true;
        return;
      }

      let addedCount = 0;
      importedList.forEach(b => {
        const exists = displayBadges.value.some(existing => 
          (existing.imgSrc && b.imgSrc && existing.imgSrc === b.imgSrc) ||
          (existing.title === b.title && existing.threadId === b.threadId)
        );
        if (!exists) {
          displayBadges.value.push(b);
          addedCount++;
        }
      });

      if (newProf.place) profile.value.place = newProf.place;
      if (newProf.rank) profile.value.rank = newProf.rank;
      if (newProf.points) profile.value.points = newProf.points;

      syncBadgesWithJson();
      persistState();
      awcImportIsError.value = false;
      awcImportStatus.value = `✓ Imported ${importedList.length} badges (${addedCount} new added).`;
      setTimeout(() => {
        showAwcImportModal.value = false;
        showAwcHtmlFallback.value = false;
        awcHtmlInput.value = '';
      }, 1500);
    };

    const handleGlobalKeydown = (e) => {
      const tag = document.activeElement?.tagName;
      const isInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable;
      if (isInput) return;

      const anyModalOpen = showAddModal.value || showAddAnimeModal.value || showEditModal.value || 
                           showEditBadgeModal.value || showDeleteModal.value || 
                           showMultiChoiceModal.value || showAuthModal.value || showAwcImportModal.value;
      if (anyModalOpen) return;

      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        const searchEl = document.getElementById('searchInput');
        if (searchEl) {
          searchEl.focus();
          searchEl.select();
        }
      } else if (e.key === 'c' || e.key === 'C') {
        e.preventDefault();
        if (showTodoListSidebar.value) {
          openAddAnimeModal(null);
        } else {
          openAddModal();
        }
      } else if (e.key === 'x' || e.key === 'X') {
        e.preventDefault();
        showTodoListSidebar.value = !showTodoListSidebar.value;
      } else if (e.key === 'v' || e.key === 'V') {
        e.preventDefault();
        toggleNotepad();
      }
    };

    const filteredDisplayBadges = computed(() => {
      let badges = [...displayBadges.value];
      if (searchQuery.value.trim()) {
        const q = searchQuery.value.toLowerCase().trim();
        badges = badges.filter(b => b.title.toLowerCase().includes(q));
      }
      if (selectedMediaTypeFilter.value !== 'all') {
        badges = badges.filter(b => getBadgeMediaType(b, challengesData.value) === selectedMediaTypeFilter.value);
      }
      if (selectedCategoryFilter.value !== 'all') {
        badges = badges.filter(b => {
          const cat = b.category || challengesData.value[b.threadId]?.category || 'Other';
          return cat.toLowerCase() === selectedCategoryFilter.value.toLowerCase();
        });
      }

      if (sortBy.value === 'name') {
        badges.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
      } else if (sortBy.value === 'category') {
        badges.sort((a, b) => {
          const catA = a.category || challengesData.value[a.threadId]?.category || 'Other';
          const catB = b.category || challengesData.value[b.threadId]?.category || 'Other';
          return catA.localeCompare(catB);
        });
      }

      return badges;
    });

    const filteredTrackCards = computed(() => {
      let cards = [...trackCards.value];
      if (searchQuery.value.trim()) {
        const q = searchQuery.value.toLowerCase().trim();
        cards = cards.filter(c => c.title.toLowerCase().includes(q));
      }
      if (selectedMediaTypeFilter.value !== 'all') {
        cards = cards.filter(c => getCardMediaType(c, challengesData.value) === selectedMediaTypeFilter.value);
      }
      if (['reviewing', 'in progress', 'construction', 'planned', 'planning'].includes(selectedStatusFilter.value)) {
        cards = cards.filter(c => {
          const st = (c.status || '').toLowerCase();
          const target = selectedStatusFilter.value === 'planning' ? 'planned' : selectedStatusFilter.value;
          return st === target || st === selectedStatusFilter.value;
        });
      }
      if (filterHasTodos.value) {
        cards = cards.filter(c => getCardTodoList(c).length > 0);
      }
      if (selectedCategoryFilter.value !== 'all') {
        cards = cards.filter(c => getCardCategory(c, challengesData.value).toLowerCase() === selectedCategoryFilter.value.toLowerCase());
      }

      if (sortBy.value === 'name') {
        cards.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
      } else if (sortBy.value === 'category') {
        cards.sort((a, b) => getCardCategory(a, challengesData.value).localeCompare(getCardCategory(b, challengesData.value)));
      } else if (sortBy.value === 'todos') {
        cards.sort((a, b) => getCardTodoList(b).length - getCardTodoList(a).length);
      } else {
        cards.sort((a, b) => (b.isReviewing === true ? 1 : 0) - (a.isReviewing === true ? 1 : 0));
      }

      return cards;
    });

    const matchesTrackFilters = (card) => {
      if (searchQuery.value.trim()) {
        const q = searchQuery.value.toLowerCase().trim();
        if (!(card.title || '').toLowerCase().includes(q)) return false;
      }
      if (selectedMediaTypeFilter.value !== 'all') {
        if (getCardMediaType(card, challengesData.value) !== selectedMediaTypeFilter.value) return false;
      }
      if (['reviewing', 'in progress', 'construction', 'planned', 'planning'].includes(selectedStatusFilter.value)) {
        const st = (card.status || '').toLowerCase();
        const target = selectedStatusFilter.value === 'planning' ? 'planned' : selectedStatusFilter.value;
        if (st !== target && st !== selectedStatusFilter.value) return false;
      }
      if (filterHasTodos.value && getCardTodoList(card).length === 0) {
        return false;
      }
      if (selectedCategoryFilter.value !== 'all') {
        if (getCardCategory(card, challengesData.value).toLowerCase() !== selectedCategoryFilter.value.toLowerCase()) return false;
      }
      return true;
    };

    const filteredHighPriorityCards = computed(() => {
      const realCards = filteredTrackCards.value.filter(c => isHighPriorityCard(c, challengesData.value));
      if (showCurrentYearClassic.value && matchesTrackFilters(dummyClassicCard.value)) {
        return [dummyClassicCard.value, ...realCards];
      }
      return realCards;
    });
    const filteredOtherCards = computed(() => filteredTrackCards.value.filter(c => !isHighPriorityCard(c, challengesData.value)));
    const filteredTimeLimitedCards = filteredHighPriorityCards;

    const getCardTodoList = (card) => {
      if (!card) return [];
      return todoList.value.filter(item => {
        if (item.cardId) {
          return item.cardId === card.id;
        }
        return String(item.threadId).trim() === String(card.threadId).trim();
      });
    };

    const filteredTodoListItems = computed(() => {
      if (todoMediaFilter.value === 'all') return todoList.value;
      return todoList.value.filter(item => {
        const matchedCard = trackCards.value.find(c => c.id === item.cardId) || 
                            trackCards.value.find(c => String(c.threadId).trim() === String(item.threadId).trim());
        const itemMedia = item.mediaType || getCardMediaType(matchedCard, challengesData.value) || challengesData.value[item.threadId]?.media || 'anime';
        return itemMedia.toLowerCase() === todoMediaFilter.value.toLowerCase();
      });
    });

    const todoTitleChallengeCounts = computed(() => {
      const counts = {};
      todoList.value.forEach(item => {
        const key = (item.animeTitle || '').toLowerCase().trim();
        if (!key) return;
        if (!counts[key]) counts[key] = new Set();
        counts[key].add(item.cardId || String(item.threadId || 'general'));
      });
      const result = {};
      Object.keys(counts).forEach(k => {
        result[k] = counts[k].size;
      });
      return result;
    });

    const groupedTodoList = computed(() => {
      const map = {};
      filteredTodoListItems.value.forEach(item => {
        const groupKey = item.cardId || item.threadId || 'general';
        if (!map[groupKey]) {
          const matchedCard = trackCards.value.find(c => c.id === item.cardId) || 
                              trackCards.value.find(c => String(c.threadId).trim() === String(item.threadId).trim());
          const challenge = challengesData.value[item.threadId];
          const challengeName = matchedCard?.title || challenge?.name || `Thread #${item.threadId || groupKey}`;
          map[groupKey] = {
            groupKey,
            cardId: matchedCard?.id || item.cardId,
            threadId: item.threadId,
            challengeName,
            commentLink: matchedCard?.commentLink,
            animes: []
          };
        }
        map[groupKey].animes.push(item);
      });
      const groups = Object.values(map);
      if (todoSortBy.value === 'title') {
        groups.forEach(g => {
          g.animes.sort((a, b) => (a.animeTitle || '').localeCompare(b.animeTitle || ''));
        });
        groups.sort((a, b) => (a.challengeName || '').localeCompare(b.challengeName || ''));
      } else if (todoSortBy.value === 'challenges') {
        const counts = todoTitleChallengeCounts.value;
        groups.forEach(g => {
          g.animes.sort((a, b) => {
            const diff = (counts[(b.animeTitle || '').toLowerCase().trim()] || 0) - (counts[(a.animeTitle || '').toLowerCase().trim()] || 0);
            return diff !== 0 ? diff : (a.animeTitle || '').localeCompare(b.animeTitle || '');
          });
        });
        groups.sort((a, b) => {
          const diff = b.animes.length - a.animes.length;
          return diff !== 0 ? diff : (a.challengeName || '').localeCompare(b.challengeName || '');
        });
      }
      return groups;
    });

    const groupedByAnimeTodoList = computed(() => {
      const map = {};
      filteredTodoListItems.value.forEach(item => {
        const key = item.animeTitle.toLowerCase().trim();
        if (!map[key]) {
          map[key] = {
            key,
            animeTitle: item.animeTitle,
            coverImage: item.coverImage,
            anilistId: item.anilistId,
            mediaType: item.mediaType || 'anime',
            challenges: []
          };
        }
        const matchedCard = trackCards.value.find(c => c.id === item.cardId) || 
                            trackCards.value.find(c => String(c.threadId).trim() === String(item.threadId).trim());
        const challengeName = matchedCard?.title || challengesData.value[item.threadId]?.name || `Thread #${item.threadId}`;
        map[key].challenges.push({
          todoId: item.id,
          cardId: item.cardId,
          threadId: item.threadId,
          challengeName,
          commentLink: matchedCard?.commentLink
        });
      });
      const items = Object.values(map);
      if (todoSortBy.value === 'title') {
        items.sort((a, b) => (a.animeTitle || '').localeCompare(b.animeTitle || ''));
      } else if (todoSortBy.value === 'challenges') {
        items.sort((a, b) => {
          const diff = b.challenges.length - a.challenges.length;
          return diff !== 0 ? diff : (a.animeTitle || '').localeCompare(b.animeTitle || '');
        });
      }
      return items;
    });

    const removeAnimeEverywhere = (animeTitle) => {
      if (!animeTitle) return;
      const target = animeTitle.toLowerCase().trim();
      const affectedItems = todoList.value.filter(item => item.animeTitle.toLowerCase().trim() === target);
      const affectedCardIds = new Set(affectedItems.map(i => i.cardId).filter(Boolean));
      const affectedThreadIds = new Set(affectedItems.map(i => String(i.threadId).trim()).filter(Boolean));

      todoList.value = todoList.value.filter(item => item.animeTitle.toLowerCase().trim() !== target);

      affectedCardIds.forEach(cid => {
        const remaining = todoList.value.filter(i => i.cardId === cid).length;
        if (remaining === 0) {
          const card = trackCards.value.find(c => c.id === cid);
          if (card && card.hadTodos) {
            card.isReviewing = true;
            card.isCompletedTodo = true;
          }
        }
      });

      affectedThreadIds.forEach(tid => {
        const remaining = todoList.value.filter(i => String(i.threadId).trim() === tid).length;
        if (remaining === 0) {
          const card = trackCards.value.find(c => String(c.threadId).trim() === tid);
          if (card && card.hadTodos) {
            card.isReviewing = true;
            card.isCompletedTodo = true;
          }
        }
      });

      persistState();
    };

    const openAddAnimeModal = (groupOrCard) => {
      addAnimeError.value = '';
      animeSearchResults.value = [];
      
      let targetCard = null;
      if (groupOrCard?.id && groupOrCard?.threadId && groupOrCard?.challengeType) {
        targetCard = groupOrCard;
      } else if (groupOrCard?.cardId) {
        targetCard = trackCards.value.find(c => c.id === groupOrCard.cardId);
      } else if (groupOrCard?.threadId) {
        targetCard = trackCards.value.find(c => String(c.threadId).trim() === String(groupOrCard.threadId).trim());
      } else if (trackCards.value.length > 0) {
        targetCard = trackCards.value[0];
      }

      addAnimeForm.value = {
        cardId: targetCard?.id || (trackCards.value[0]?.id || ''),
        threadId: targetCard?.threadId || (trackCards.value[0]?.threadId || ''),
        animeTitle: '',
        coverImage: '',
        anilistId: null,
        mediaType: 'anime'
      };
      showAddAnimeModal.value = true;
    };

    const onSearchAnimeInput = () => {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(async () => {
        const q = addAnimeForm.value.animeTitle.trim();
        if (q.length >= 2) {
          animeSearchResults.value = await searchAniListMedia(q, currentTargetMediaType.value);
        }
      }, 400);
    };

    const searchAniListAnime = async () => {
      const q = addAnimeForm.value.animeTitle.trim();
      if (q.length >= 2) {
        animeSearchResults.value = await searchAniListMedia(q, currentTargetMediaType.value);
      }
    };

    const selectAnimeResult = (anime) => {
      addAnimeForm.value.animeTitle = anime.title.english || anime.title.romaji;
      addAnimeForm.value.coverImage = anime.coverImage?.medium || '';
      addAnimeForm.value.anilistId = anime.id;
      addAnimeForm.value.mediaType = currentTargetMediaType.value;
      animeSearchResults.value = [];
    };

    const proceedAddAnime = () => {
      if (!addAnimeForm.value.cardId && !addAnimeForm.value.threadId) {
        addAnimeError.value = 'Please select a target challenge.';
        return;
      }
      if (!addAnimeForm.value.animeTitle.trim()) {
        addAnimeError.value = 'Please specify a title.';
        return;
      }
      const targetCard = trackCards.value.find(c => c.id === addAnimeForm.value.cardId) || 
                         trackCards.value.find(c => String(c.threadId).trim() === String(addAnimeForm.value.threadId).trim());

      const cardId = targetCard?.id || addAnimeForm.value.cardId;
      const threadId = targetCard?.threadId || addAnimeForm.value.threadId;
      const mediaType = currentTargetMediaType.value || 'anime';

      todoList.value.push({
        id: 'todo-' + Date.now() + '-' + Math.random().toString(36).substr(2, 4),
        cardId,
        threadId,
        animeTitle: addAnimeForm.value.animeTitle.trim(),
        coverImage: addAnimeForm.value.coverImage.trim(),
        anilistId: addAnimeForm.value.anilistId,
        mediaType
      });

      if (targetCard) {
        targetCard.hadTodos = true;
        targetCard.isCompletedTodo = false;
      }

      persistState();
      showAddAnimeModal.value = false;
    };

    const removeTodoAnime = (todoId) => {
      const item = todoList.value.find(i => i.id === todoId);
      const affectedCardId = item?.cardId;
      const affectedThreadId = item ? String(item.threadId).trim() : null;

      todoList.value = todoList.value.filter(i => i.id !== todoId);

      if (affectedCardId) {
        const remaining = todoList.value.filter(i => i.cardId === affectedCardId).length;
        if (remaining === 0) {
          const card = trackCards.value.find(c => c.id === affectedCardId);
          if (card && card.hadTodos) {
            card.isReviewing = true;
            card.isCompletedTodo = true;
          }
        }
      } else if (affectedThreadId) {
        const remaining = todoList.value.filter(i => String(i.threadId).trim() === affectedThreadId).length;
        if (remaining === 0) {
          const card = trackCards.value.find(c => String(c.threadId).trim() === affectedThreadId);
          if (card && card.hadTodos) {
            card.isReviewing = true;
            card.isCompletedTodo = true;
          }
        }
      }

      persistState();
    };

    const closeContextMenu = () => {
      contextMenu.value.visible = false;
      linkContextMenu.value.visible = false;
      showMasterFilterMenu.value = false;
    };

    const onBodyContextMenu = () => {
      if (contextMenu.value.visible || linkContextMenu.value.visible) closeContextMenu();
    };

    const openLinkContextMenu = (event, url) => {
      if (linkContextMenu.value.visible) {
        closeContextMenu();
        return;
      }
      closeContextMenu();
      linkContextMenu.value = {
        visible: true,
        x: Math.min(event.clientX, window.innerWidth - 180),
        y: Math.min(event.clientY, window.innerHeight - 100),
        url
      };
    };

    const openTargetLink = () => {
      if (linkContextMenu.value.url) window.open(linkContextMenu.value.url, '_blank');
      linkContextMenu.value.visible = false;
    };

    const copyTargetLink = async () => {
      if (linkContextMenu.value.url) {
        try {
          await navigator.clipboard.writeText(linkContextMenu.value.url);
        } catch (e) {
          const input = document.createElement('input');
          input.value = linkContextMenu.value.url;
          document.body.appendChild(input);
          input.select();
          document.execCommand('copy');
          document.body.removeChild(input);
        }
      }
      linkContextMenu.value.visible = false;
    };

    const openContextMenu = (event, item, type) => {
      if (contextMenu.value.visible) {
        closeContextMenu();
        return;
      }
      closeContextMenu();
      contextMenu.value = {
        visible: true,
        x: Math.min(event.clientX, window.innerWidth - 180),
        y: Math.min(event.clientY, window.innerHeight - 150),
        targetItem: item,
        type
      };
    };

    onMounted(async () => {
      window.addEventListener('keydown', handleGlobalKeydown);

      try {
        isDbLoading.value = true;
        const data = await fetchDbInitData();
        const challenges = data.challenges || [];
        const badges = data.badges || [];

        const challengesMap = {};
        if (Array.isArray(challenges)) {
          challenges.forEach(c => {
            const tid = String(c.challengeId ?? c.threadId ?? c.id ?? '').trim();
            if (tid) {
              const m = String(c.media || c.mediaType || 'anime').toLowerCase();
              const obj = {
                ...c,
                name: c.name || c.title || `Thread #${tid}`,
                category: c.category || 'Other',
                type: c.type || 'single',
                mediaType: m
              };
              challengesMap[`${m}:${tid}`] = obj;
              if (!challengesMap[tid] || m === 'anime') {
                challengesMap[tid] = obj;
              }
            }
          });
        }

        const badgesMap = {};
        if (Array.isArray(badges)) {
          badges.forEach(b => {
            const bid = String(b.badgeId ?? b.challengeId ?? b.threadId ?? b.id ?? '').trim();
            if (bid) {
              const imgs = Array.isArray(b.images) ? b.images : (b.images ? [b.images] : (b.badgeImg ? [b.badgeImg] : []));
              const m = String(b.media || 'anime').toLowerCase();
              badgesMap[`${m}:${bid}`] = imgs;
              if (!badgesMap[bid] || m === 'anime') {
                badgesMap[bid] = imgs;
              }
            }
          });
        }

        challengesData.value = challengesMap;
        badgesData.value = badgesMap;
        console.log(`[Archive] Loaded ${Object.keys(challengesMap).length} challenges and ${Object.keys(badgesMap).length} badges (Source: ${data.source || 'default'}).`);
      } catch (err) {
        console.error('Failed to load challenge data:', err);
        dbError.value = err.message || 'Failed to load challenge data.';
      } finally {
        isDbLoading.value = false;
      }

      // Read SSR initial state rendered by Pug from MongoDB for req.user._id
      let initialState = null;
      try {
        const el = document.getElementById('initial-state');
        if (el && el.textContent) {
          initialState = JSON.parse(el.textContent);
        }
      } catch (e) {
        console.warn('Could not parse initial state:', e);
      }

      if (initialState && initialState.dbError) {
        dbError.value = initialState.dbError;
      }

      if (initialState && initialState.authenticated && initialState.user) {
        await loadUserData(initialState.user.username, initialState.data);
      } else {
        try {
          const me = await fetchCurrentUser();
          if (me && me.authenticated && me.user) {
            await loadUserData(me.user.username, me.data);
          } else {
            showAuthModal.value = true;
          }
        } catch (e) {
          if (!dbError.value) dbError.value = e.message || 'Unable to reach MongoDB.';
          showAuthModal.value = true;
        }
      }

      syncBadgesWithDb();

      const handleDocumentClick = (e) => {
        if (showMasterFilterMenu.value) {
          const filterPanel = document.querySelector('.master-filter-menu');
          const filterBtn = document.querySelector('.btn-icon[title*="Filter"]') || document.querySelector('.master-filter-btn');
          if (filterPanel && !filterPanel.contains(e.target) && (!filterBtn || !filterBtn.contains(e.target))) {
            showMasterFilterMenu.value = false;
            openDropdown.value = '';
          }
        }
      };
      document.addEventListener('click', handleDocumentClick);

      onBeforeUnmount(() => {
        clearTimeout(notepadSyncTimer);
        document.removeEventListener('click', handleDocumentClick);
        window.removeEventListener('keydown', handleGlobalKeydown);
      });
    });

    const getGenreModeBadgeChoices = (itemOrCtx) => {
      if (!itemOrCtx) return [];
      const tid = itemOrCtx.threadId;
      const media = itemOrCtx.mediaType || getCardMediaType(itemOrCtx, challengesData.value);
      const bList = getBadgesById(tid, media);
      const modes = [
        { label: 'Easy Mode', img: bList[0] || '' },
        { label: 'Normal Mode', img: bList[1] || bList[0] || '' },
        { label: 'Hard Mode', img: bList[2] || bList[0] || '' },
        { label: 'Mastery', img: bList[3] || bList[0] || '' }
      ];
      return modes.filter(m => !!m.img);
    };

    const getMonthlyModeBadgeChoices = (itemOrCtx) => {
      if (!itemOrCtx) return [];
      const tid = itemOrCtx.threadId;
      const media = itemOrCtx.mediaType || getCardMediaType(itemOrCtx, challengesData.value);
      const bList = getBadgesById(tid, media);
      const modes = [
        { label: 'Easy Mode', img: bList[0] || '' },
        { label: 'Hard Mode', img: bList[1] || bList[0] || '' }
      ];
      return modes.filter(m => !!m.img);
    };

    const confirmModeChoice = (selectedImg, modeLabel) => {
      if (!multiChoiceContext.value) return;
      const { threadId, commentLink, challengeName, category, mediaType, sourceCardId } = multiChoiceContext.value;

      const titleSuffix = modeLabel ? `: ${modeLabel}` : '';
      const upperName = challengeName.toUpperCase();
      const finalTitle = titleSuffix && !upperName.includes('MODE') && !upperName.includes('MASTERY')
        ? `${challengeName}${titleSuffix}`
        : challengeName;

      displayBadges.value.unshift({
        id: 'display-' + Date.now(),
        threadId,
        commentLink,
        title: finalTitle,
        imgSrc: selectedImg,
        category: category || challengesData.value[threadId]?.category || 'Other',
        mediaType: mediaType || challengesData.value[threadId]?.mediaType || 'anime'
      });

      if (sourceCardId) {
        const sourceCard = trackCards.value.find(c => c.id === sourceCardId);
        const cType = (sourceCard?.challengeType || '').toLowerCase();
        const isUpgradeOrMulti = cType === 'upgrade' || cType === 'multi';

        if (isUpgradeOrMulti) {
          showRetentionPopup(
            cType === 'upgrade' ? 'UPGRADE CHALLENGE LOGGED' : 'MULTI CHALLENGE LOGGED',
            `"${finalTitle}" has been added to your Display tab. Since this is an ${cType.toUpperCase()} challenge, this card remains in your Track tab for further tracking.`,
            finalTitle,
            selectedImg
          );
        } else {
          trackCards.value = trackCards.value.filter(c => c.id !== sourceCardId);
          showToast(`✓ Badge added to Display Archive!`);
        }
      }

      persistState();
      showMultiChoiceModal.value = false;
      multiChoiceContext.value = null;
    };

    const confirmMultiChoice = (selectedImg) => {
      if (!multiChoiceContext.value) return;
      const { threadId, commentLink, challengeName, category, mediaType, sourceCardId, isGenre, isMonthly } = multiChoiceContext.value;
      const badgeList = getBadgesById(threadId, mediaType);
      const idx = badgeList.indexOf(selectedImg);

      let titleSuffix = '';
      if (isGenre) {
        const genreModes = [': Easy Mode', ': Normal Mode', ': Hard Mode', ': Mastery'];
        titleSuffix = genreModes[idx] || '';
      } else if (isMonthly) {
        titleSuffix = idx === 1 ? ': Hard Mode' : ': Easy Mode';
      }

      const upperName = challengeName.toUpperCase();
      const finalTitle = titleSuffix && !upperName.includes('MODE') && !upperName.includes('MASTERY')
        ? `${challengeName}${titleSuffix}`
        : challengeName;

      displayBadges.value.unshift({
        id: 'display-' + Date.now(),
        threadId,
        commentLink,
        title: finalTitle,
        imgSrc: selectedImg,
        category: category || challengesData.value[threadId]?.category || 'Other',
        mediaType: mediaType || challengesData.value[threadId]?.mediaType || 'anime'
      });

      if (sourceCardId) {
        const sourceCard = trackCards.value.find(c => c.id === sourceCardId);
        const cType = (sourceCard?.challengeType || '').toLowerCase();
        const isUpgradeOrMulti = cType === 'upgrade' || cType === 'multi';

        if (isUpgradeOrMulti) {
          showRetentionPopup(
            cType === 'upgrade' ? 'UPGRADE CHALLENGE LOGGED' : 'MULTI CHALLENGE LOGGED',
            `"${finalTitle}" has been added to your Display tab. Since this is an ${cType.toUpperCase()} challenge, this card remains in your Track tab for future updates.`,
            finalTitle,
            selectedImg
          );
        } else {
          trackCards.value = trackCards.value.filter(c => c.id !== sourceCardId);
          showToast(`✓ Badge added to Display Archive!`);
        }
      }

      persistState();
      showMultiChoiceModal.value = false;
      multiChoiceContext.value = null;
    };

    const completeCard = (card) => {
      if (!card) return;
      const threadId = String(card.threadId);
      const challenge = challengesData.value[threadId] || { name: card.title, type: card.challengeType || 'single', category: card.category || 'Other', mediaType: getCardMediaType(card, challengesData.value) };
      const badgeList = badgesData.value[threadId] || (card.badgeImg ? [card.badgeImg] : []);
      const cType = (card.challengeType || challenge.type || 'single').toLowerCase();
      const isRetainedType = cType === 'upgrade' || cType === 'multi';

      // 1. Genre:
      if (isGenreCard(card, challengesData.value)) {
        const mode = (card.mode || 'easy').toLowerCase();
        const modeIndexMap = { easy: 0, normal: 1, hard: 2, mastery: 3 };
        const badgeIndex = modeIndexMap[mode] ?? 0;
        const selectedImg = badgeList[badgeIndex] || badgeList[0] || card.badgeImg || '';

        const modeCap = mode.charAt(0).toUpperCase() + mode.slice(1).toLowerCase();
        const modeTitle = `${card.title}: ${modeCap}`;

        displayBadges.value.unshift({
          id: 'display-' + Date.now(),
          threadId,
          commentLink: card.commentLink,
          title: modeTitle,
          imgSrc: selectedImg,
          category: 'Genre',
          mediaType: getCardMediaType(card, challengesData.value)
        });

        if (mode === 'mastery') {
          trackCards.value = trackCards.value.filter(c => c.id !== card.id);
          persistState();
          showToast(`✓ Mastery badge added to Display Archive!`);
        } else {
          persistState();
          showRetentionPopup(
            'GENRE MODE BADGE LOGGED',
            `"${modeTitle}" has been logged to your Display tab. Since this is a progressive Genre challenge, this card remains in your Track tab for your next tier/mode.`,
            modeTitle,
            selectedImg
          );
          openEditModal(card);
        }
        closeContextMenu();
        return;
      }

      // 2. Monthly:
      if (isMonthlyCard(card, challengesData.value)) {
        const mLower = (card.mode || '').toLowerCase();
        const titleLower = (card.title || '').toLowerCase();
        const isHard = mLower === 'hard' || titleLower.includes('hard');
        const badgeIndex = isHard ? 1 : 0;
        const selectedImg = badgeList[badgeIndex] || badgeList[0] || card.badgeImg || '';
        const modeLabel = isHard ? 'Hard Mode' : 'Easy Mode';

        displayBadges.value.unshift({
          id: 'display-' + Date.now(),
          threadId,
          commentLink: card.commentLink,
          title: card.title.toUpperCase().includes('MODE') ? card.title : `${card.title}: ${modeLabel}`,
          imgSrc: selectedImg,
          category: 'Monthly',
          mediaType: getCardMediaType(card, challengesData.value)
        });

        trackCards.value = trackCards.value.filter(c => c.id !== card.id);
        persistState();
        showToast(`✓ Monthly badge added to Display Archive!`);
        closeContextMenu();
        return;
      }

      // 3. For challenges with more than one badge: ask the user
      if (badgeList.length > 1) {
        multiChoiceImages.value = badgeList;
        multiChoiceContext.value = {
          threadId,
          commentLink: card.commentLink,
          challengeName: card.title,
          category: getCardCategory(card, challengesData.value),
          mediaType: getCardMediaType(card, challengesData.value),
          sourceCardId: card.id,
          challengeType: cType,
          isRetainedType
        };
        showMultiChoiceModal.value = true;
        closeContextMenu();
        return;
      }

      // 4. Default / Single badge
      const finalImg = card.badgeImg || badgeList[0] || '';
      displayBadges.value.unshift({
        id: 'display-' + Date.now(),
        threadId,
        commentLink: card.commentLink,
        title: card.title,
        imgSrc: finalImg,
        category: getCardCategory(card, challengesData.value),
        mediaType: getCardMediaType(card, challengesData.value)
      });

      if (isRetainedType) {
        persistState();
        showRetentionPopup(
          cType === 'upgrade' ? 'UPGRADE CHALLENGE LOGGED' : 'MULTI-TIER CHALLENGE LOGGED',
          `"${card.title}" has been added to your Display tab. Because this is an [${cType.toUpperCase()}] challenge, the card stays in your Track tab for future updates.`,
          card.title,
          finalImg
        );
      } else {
        trackCards.value = trackCards.value.filter(c => c.id !== card.id);
        persistState();
        showToast(`✓ Badge added to Display Archive!`);
      }
      closeContextMenu();
    };

    const openEditModal = (card) => {
      editingCard.value = card;
      editCardForm.value = {
        title: card.title,
        commentLink: card.commentLink,
        mode: card.mode || 'easy',
        cutOffDate: card.cutOffDate || ''
      };
      showEditModal.value = true;
    };

    const saveCardEdit = () => {
      if (!editingCard.value) return;

      editingCard.value.title = editCardForm.value.title.trim() || editingCard.value.title;
      editingCard.value.commentLink = editCardForm.value.commentLink.trim() || editingCard.value.commentLink;

      if (isGenreCard(editingCard.value, challengesData.value)) {
        editingCard.value.mode = editCardForm.value.mode || 'easy';
        editingCard.value.cutOffDate = editCardForm.value.cutOffDate.trim();
        if (editingCard.value.cutOffDate) fetchAniListCompletedData();
      }

      const newThreadId = extractThreadId(editingCard.value.commentLink);
      if (newThreadId) {
        editingCard.value.threadId = String(newThreadId);
        const bList = badgesData.value[newThreadId];
        if (bList && bList.length > 0) {
          if (isGenreCard(editingCard.value, challengesData.value)) {
            const modeIndexMap = { easy: 0, normal: 1, hard: 2, mastery: 3 };
            const idx = modeIndexMap[editingCard.value.mode] ?? 0;
            editingCard.value.badgeImg = bList[idx] || bList[0];
          } else {
            editingCard.value.badgeImg = bList[0];
          }
        }
        if (challengesData.value[newThreadId]?.category) {
          editingCard.value.category = challengesData.value[newThreadId].category;
        }
        if (challengesData.value[newThreadId]?.media || challengesData.value[newThreadId]?.mediaType) {
          editingCard.value.mediaType = challengesData.value[newThreadId].media || challengesData.value[newThreadId].mediaType;
        }
      }

      if (isSeasonalCard(editingCard.value, challengesData.value) || isMonthlyCard(editingCard.value, challengesData.value)) {
        fetchAniListCompletedData();
      }

      persistState();
      showEditModal.value = false;
      editingCard.value = null;
    };

    const openEditDisplayBadgeModal = (badge) => {
      editingBadgeItem.value = badge;
      editBadgeImageForm.value = {
        title: badge.title || '',
        imgSrc: badge.imgSrc || ''
      };
      showEditBadgeModal.value = true;
    };

    const saveDisplayBadgeEdit = async () => {
      if (!editingBadgeItem.value) return;
      const target = editingBadgeItem.value;
      const newTitle = editBadgeImageForm.value.title.trim() || target.title;
      const newImg = editBadgeImageForm.value.imgSrc.trim();

      target.title = newTitle;
      target.imgSrc = newImg;

      const tid = String(target.threadId);
      if (tid && newImg) {
        if (!badgesData.value[tid]) badgesData.value[tid] = [];
        if (!badgesData.value[tid].includes(newImg)) badgesData.value[tid].unshift(newImg);
      }

      if (currentUser.value && target.id) {
        try {
          await updateDisplayBadgeInDb(target.id, { title: newTitle, imgSrc: newImg });
        } catch (err) {
          // Fall back to full user sync (e.g. if badge was just added)
          await persistState();
        }
      } else {
        await persistState();
      }

      showToast('✓ Display badge updated.');
      showEditBadgeModal.value = false;
      editingBadgeItem.value = null;
    };

    const toggleReviewCard = (card) => {
      if (!card) return;
      card.isReviewing = !card.isReviewing;
      if (!card.isReviewing) {
        card.isCompletedTodo = false;
      }
      persistState();
      closeContextMenu();
    };

    const promptDelete = (item, type) => {
      itemToDelete.value = item;
      deleteItemType.value = type;
      showDeleteModal.value = true;
      closeContextMenu();
    };

    const cancelDelete = () => {
      showDeleteModal.value = false;
      itemToDelete.value = null;
      deleteItemType.value = null;
    };

    const confirmDelete = () => {
      if (!itemToDelete.value || !deleteItemType.value) return;
      if (deleteItemType.value === 'track') {
        trackCards.value = trackCards.value.filter(c => c.id !== itemToDelete.value.id);
      } else if (deleteItemType.value === 'display') {
        displayBadges.value = displayBadges.value.filter(b => b.id !== itemToDelete.value.id);
      }
      persistState();
      cancelDelete();
    };

    return {
      isDbLoading,
      dbError,
      activeTab,
      searchQuery,
      currentUser,
      showAuthModal,
      authMode,
      authLoading,
      authForm,
      authError,
      openAuthModal,
      handleAuthSubmit,
      handleLogout,
      handleImportJsonFile,
      showAwcImportModal,
      awcImportUrl,
      awcImportLoading,
      awcImportStatus,
      awcImportIsError,
      showAwcHtmlFallback,
      awcHtmlInput,
      openAwcImportModal,
      handleAwcImport,
      showMasterFilterMenu,
      isAnyFilterActive,
      toggleMasterFilterMenu,
      selectedMediaTypeFilter,
      setMediaTypeFilter,
      selectedStatusFilter,
      selectedCategoryFilter,
      availableCategories,
      getCardCategory: (c) => getCardCategory(c, challengesData.value),
      getCardMediaType: (c) => getCardMediaType(c, challengesData.value),
      getBadgeMediaType: (b) => getBadgeMediaType(b, challengesData.value),
      isGenreCard: (c) => isGenreCard(c, challengesData.value),
      isClassicCard: (c) => isClassicCard(c, challengesData.value),
      isSeasonalCard: (c) => isSeasonalCard(c, challengesData.value),
      isMonthlyCard: (c) => isMonthlyCard(c, challengesData.value),
      isHighPriorityCard: (c) => isHighPriorityCard(c, challengesData.value),
      isTimeLimitedCard: (c) => isTimeLimitedCard(c, challengesData.value),
      isCardEditable: (c) => isCardEditable(c, challengesData.value),
      shouldShowCountPill: (c) => shouldShowCountPill(c, challengesData.value),
      getAniListStat,
      profile,
      displayBadges,
      filteredDisplayBadges,
      trackCards,
      filteredTrackCards,
      filteredHighPriorityCards,
      filteredTimeLimitedCards,
      filteredOtherCards,
      showTodoListSidebar,
      todoViewMode,
      todoSortBy,
      todoMediaFilter,
      toggleTodoMediaFilter,
      currentTargetMediaType,
      getChallengeLink,
      todoList,
      groupedTodoList,
      groupedByAnimeTodoList,
      removeAnimeEverywhere,
      getCardTodoList,
      getAniListUrl,
      showAddAnimeModal,
      addAnimeForm,
      animeSearchResults,
      addAnimeError,
      openAddAnimeModal,
      onSearchAnimeInput,
      searchAniListAnime,
      selectAnimeResult,
      proceedAddAnime,
      removeTodoAnime,
      showEditBadgeModal,
      editingBadgeItem,
      editBadgeImageForm,
      openEditDisplayBadgeModal,
      saveDisplayBadgeEdit,
      showAddModal,
      newCommentInput,
      inputError,
      openAddModal,
      proceedAdd,
      showMultiChoiceModal,
      multiChoiceImages,
      multiChoiceContext,
      confirmMultiChoice,
      editingCard,
      showEditModal,
      editCardForm,
      openEditModal,
      saveCardEdit,
      showDeleteModal,
      itemToDelete,
      deleteItemType,
      promptDelete,
      cancelDelete,
      confirmDelete,
      contextMenu,
      linkContextMenu,
      openLinkContextMenu,
      openTargetLink,
      copyTargetLink,
      openContextMenu,
      closeContextMenu,
      onBodyContextMenu,
      toggleReviewCard,
      completeCard,
      persistState,
      // Toast & Retention Notice
      toastMessage,
      showToast,
      retentionNotice,
      showRetentionPopup,
      // Sorting & Filters
      sortBy,
      filterHasTodos,
      openDropdown,
      toggleFilterDropdown,
      mediaFilterSearch,
      statusFilterSearch,
      categoryFilterSearch,
      filteredMediaOptions,
      filteredStatusOptions,
      filteredCategoryOptions,
      resetAllFilters,
      applyFilters,
      onAddAnimeCardChange,
      // Notepad Multi-Notes
      showNotepadDrawer,
      notesList,
      activeNoteId,
      activeNote,
      toggleNotepad,
      notepadWordCount,
      createNewNote,
      deleteNote,
      copyNoteContent,
      copyActiveNote,
      clearActiveNote,
      saveNotepad,
      copyNotepadText,
      clearNotepadText,
      // Date Retrieve (Notepad)
      canRunDateRetrieve,
      isRetrievingDates,
      runDateRetrieveOnNotepad,
      // Floating classic season cover tooltip
      seasonCoverTooltip,
      showSeasonCoverTooltip,
      hideSeasonCoverTooltip,
      // Toggleable current-year dummy classic card
      currentYear,
      showCurrentYearClassic,
      toggleCurrentYearClassic
    };
  }
}).mount('#app');