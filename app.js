/**
 * Masterscan Engineering Pte Ltd — NDT Equipment Tracking Frontend
 * Works seamlessly in:
 *   1) Native Google Apps Script HtmlService (google.script.run)
 *   2) External Web App connected to Apps Script /exec API URL (fetch)
 *   3) Local / Offline Demo Mode (localStorage seeded with all 175 equipment records)
 */
(function () {
  'use strict';

  var STORAGE_KEYS = {
    DEMO_STATE: 'ms_demo_state_v1',
    SESSION: 'ms_portal_session_v1',
    GAS_URL: 'ms_gas_webapp_url_v1',
    QR_BASE_URL: 'ms_qr_base_url_v1',
    RECENT_TECHS: 'ms_recent_techs_v1'
  };

  var appState = {
    mode: 'local', // 'gas-native' | 'gas-api' | 'local'
    session: null,
    webAppUrl: '',
    links: null,
    equipment: [],
    categories: null,
    logs: [],
    actionSummary: { total: 0, available: 0, exited: 0, inReturned: 0, sentForCalibration: 0 },
    currentTab: 'master',
    currentActionView: 'available',
    selectedQrEquip: null,
    scanContext: {
      globalNo: '',
      qtyId: '',
      departments: [],
      namesByDept: {},
      techToken: '',
      technician: null,
      equipment: null,
      openExit: null,
      mode: 'EXIT',
      capturedTimestampDisplay: '',
      capturedIso: '',
      rawImage: null,
      workerRawImage: null,
      stampedDataUrl: '',
      cameraStream: null,
      cameraFacingLogin: 'user',
      cameraFacingPortal: 'environment',
      timerId: null
    }
  };

  /* -------------------- Utilities -------------------- */
  function $(id) { return document.getElementById(id); }

  function escHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDisplayDateTime(d) {
    var date = d || new Date();
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var dd = ('0' + date.getDate()).slice(-2);
    var mmm = months[date.getMonth()];
    var yyyy = date.getFullYear();
    var hours = date.getHours();
    var ampm = hours >= 12 ? 'PM' : 'AM';
    var h12 = hours % 12 || 12;
    var hh = ('0' + h12).slice(-2);
    var min = ('0' + date.getMinutes()).slice(-2);
    var sec = ('0' + date.getSeconds()).slice(-2);
    return dd + '-' + mmm + '-' + yyyy + ' ' + hh + ':' + min + ':' + sec + ' ' + ampm;
  }

  function toYmdDate(isoOrDisplay) {
    var s = String(isoOrDisplay || '').trim();
    if (!s) return '';
    // ISO string check
    var isoM = s.match(/^(\d{4}-\d{2}-\d{2})/);
    if (isoM) {
      var d = new Date(s);
      if (!isNaN(d.getTime())) {
        return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
      }
      return isoM[1];
    }
    // dd-MMM-yyyy check
    var dm = s.match(/^(\d{2})-([A-Za-z]{3})-(\d{4})/);
    if (dm) {
      var map = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };
      if (map[dm[2]]) return dm[3] + '-' + map[dm[2]] + '-' + dm[1];
    }
    return '';
  }

  function isNativeGas() {
    return typeof google !== 'undefined' && google.script && google.script.run;
  }

  function getHardcodedGasUrl() {
    var meta = document.querySelector('meta[name="gas-webapp-url"]');
    if (meta && meta.content && meta.content.trim()) {
      return String(meta.content).trim().replace(/\/+$/, '');
    }
    if (window.MASTERSCAN_CONFIG && window.MASTERSCAN_CONFIG.GAS_WEBAPP_URL) {
      return String(window.MASTERSCAN_CONFIG.GAS_WEBAPP_URL).trim().replace(/\/+$/, '');
    }
    return '';
  }

  function normalizeWebBaseUrl(raw) {
    var s = String(raw || '').trim();
    if (!s) return '';
    return s.replace(/\/index\.html$/i, '/').replace(/\/+$/, '/');
  }

  function getHardcodedQrBaseUrl() {
    var metaGh = document.querySelector('meta[name="github-pages-url"]');
    if (metaGh && metaGh.content && metaGh.content.trim()) {
      return normalizeWebBaseUrl(metaGh.content);
    }
    var meta = document.querySelector('meta[name="qr-base-url"]');
    if (meta && meta.content && meta.content.trim()) {
      return normalizeWebBaseUrl(meta.content);
    }
    if (window.MASTERSCAN_CONFIG && window.MASTERSCAN_CONFIG.QR_BASE_URL) {
      return normalizeWebBaseUrl(window.MASTERSCAN_CONFIG.QR_BASE_URL);
    }
    return '';
  }

  function isLocalhostOrFile() {
    var proto = window.location.protocol;
    var host = window.location.hostname || '';
    return proto === 'file:' || host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '[::1]';
  }

  function getConfiguredGasUrl() {
    if (window.GAS_CONFIG && window.GAS_CONFIG.webAppUrl) {
      return String(window.GAS_CONFIG.webAppUrl).trim().replace(/\/+$/, '');
    }
    try {
      var paramGas = new URLSearchParams(window.location.search).get('gas');
      if (paramGas) {
        var cleanParam = String(paramGas).trim().replace(/\/+$/, '');
        localStorage.setItem(STORAGE_KEYS.GAS_URL, cleanParam);
        return cleanParam;
      }
    } catch (e) {}
    var stored = String(localStorage.getItem(STORAGE_KEYS.GAS_URL) || '').trim().replace(/\/+$/, '');
    if (stored) return stored;
    return getHardcodedGasUrl();
  }

  function hasLiveQrBaseUrl() {
    if (isNativeGas() && appState.webAppUrl) return true;
    var savedQr = String(localStorage.getItem(STORAGE_KEYS.QR_BASE_URL) || '').trim();
    if (savedQr && /^https?:\/\//i.test(savedQr)) return true;
    var cfgQr = getHardcodedQrBaseUrl();
    if (cfgQr && /^https?:\/\//i.test(cfgQr)) return true;
    return !isLocalhostOrFile();
  }

  function getQrBaseUrl() {
    if (isNativeGas() && appState.webAppUrl) {
      return appState.webAppUrl.replace(/\/+$/, '');
    }
    var savedQr = String(localStorage.getItem(STORAGE_KEYS.QR_BASE_URL) || '').trim();
    if (savedQr && /^https?:\/\//i.test(savedQr)) return normalizeWebBaseUrl(savedQr);
    var cfgQr = getHardcodedQrBaseUrl();
    if (cfgQr && /^https?:\/\//i.test(cfgQr)) return cfgQr;

    // If portal is hosted on GitHub Pages or a real web domain, QR opens this site directly
    if (!isLocalhostOrFile()) {
      return normalizeWebBaseUrl(window.location.origin + window.location.pathname);
    }

    // Local file:// preview before GitHub Pages URL is pasted in index.html
    return 'https://your-username.github.io/your-repo/';
  }

  function buildScanUrl(eq) {
    var base = getQrBaseUrl();
    var sep = base.indexOf('?') !== -1 ? '&' : '?';
    var url = base + sep + 'page=scan&g=' + encodeURIComponent(eq.globalNo) + '&id=' + encodeURIComponent(eq.qtyId);
    // If GAS URL was overridden dynamically at runtime (not embedded in index.html/config.js), attach &gas=
    var activeGas = getConfiguredGasUrl();
    if (!isNativeGas() && activeGas && !getHardcodedGasUrl() && base !== activeGas) {
      url += '&gas=' + encodeURIComponent(activeGas);
    }
    return url;
  }

  function showModal(id) { $(id).classList.remove('hidden'); }
  function hideModal(id) { $(id).classList.add('hidden'); }

  function getRecentTechNames() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEYS.RECENT_TECHS) || '[]');
    } catch (e) { return []; }
  }

  function saveRecentTechName(name) {
    var clean = String(name || '').trim();
    if (!clean) return;
    var list = getRecentTechNames().filter(function (n) { return n.toLowerCase() !== clean.toLowerCase(); });
    list.unshift(clean);
    localStorage.setItem(STORAGE_KEYS.RECENT_TECHS, JSON.stringify(list.slice(0, 8)));
  }

  /* -------------------- Local Demo Data Store -------------------- */
  function loadDemoStore() {
    var seed = (window.MASTERSCAN_SEED && window.MASTERSCAN_SEED.equipment) ? window.MASTERSCAN_SEED.equipment : [];
    var seedCats = (window.MASTERSCAN_SEED && window.MASTERSCAN_SEED.categories) ? window.MASTERSCAN_SEED.categories : [];
    var seedSig = seed.length + ':' + seedCats.length;
    try {
      var raw = localStorage.getItem(STORAGE_KEYS.DEMO_STATE);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed._seedSig === seedSig) {
          parsed.customCategories = Array.isArray(parsed.customCategories) ? parsed.customCategories : [];
          parsed.removedCategories = Array.isArray(parsed.removedCategories) ? parsed.removedCategories : [];
          parsed.technicians = Array.isArray(parsed.technicians) ? parsed.technicians : [];
          return parsed;
        }
      }
    } catch (e) {}
    var cloned = seed.map(function (item) {
      return Object.assign({}, item, { globalNo: String(item.globalNo), catSNo: String(item.catSNo) });
    });
    var fresh = {
      _seedSig: seedSig,
      equipment: cloned,
      logs: [],
      customCategories: [],
      removedCategories: [],
      technicians: []
    };
    saveDemoStore(fresh);
    return fresh;
  }

  function saveDemoStore(store) {
    localStorage.setItem(STORAGE_KEYS.DEMO_STATE, JSON.stringify(store));
  }

  function computeActiveCategories(equipment, customCats, removedCats) {
    var cats = [];
    var seen = {};
    var removedMap = {};
    (removedCats || []).forEach(function (c) {
      var k = String(c || '').trim().toLowerCase();
      if (k) removedMap[k] = true;
    });
    var base = (window.MASTERSCAN_SEED && window.MASTERSCAN_SEED.categories) || [];
    base.forEach(function (c) {
      var clean = String(c || '').trim();
      var k = clean.toLowerCase();
      if (clean && !removedMap[k] && !seen[k]) { seen[k] = true; cats.push(clean); }
    });
    (customCats || []).forEach(function (c) {
      var clean = String(c || '').trim();
      var k = clean.toLowerCase();
      if (clean && !removedMap[k] && !seen[k]) { seen[k] = true; cats.push(clean); }
    });
    (equipment || []).forEach(function (eq) {
      var clean = String(eq.category || '').trim();
      var k = clean.toLowerCase();
      if (clean && !seen[k]) { seen[k] = true; cats.push(clean); }
    });
    return cats;
  }

  function computeDerivedBootstrap(equipment, logs, extra) {
    var openByGlobal = {};
    for (var i = 0; i < logs.length; i++) {
      if (logs[i].status === 'Exited') {
        openByGlobal[String(logs[i].globalNo)] = logs[i];
      }
    }
    var availableCount = 0;
    var exitedCount = 0;
    var sentCalCount = 0;
    var enriched = equipment.map(function (eq) {
      var copy = Object.assign({}, eq);
      var open = openByGlobal[String(copy.globalNo)] || null;
      var isCal = String(copy.remark || '').toLowerCase().indexOf('sent for calibration') !== -1;
      if (isCal) sentCalCount++;
      if (open) {
        copy.trackingStatus = 'Exited';
        copy.availabilityStatus = 'Unavailable';
        copy.activeExit = open;
        exitedCount++;
      } else if (isCal) {
        copy.trackingStatus = 'Sent for Calibration';
        copy.availabilityStatus = 'Available';
        copy.activeExit = null;
      } else {
        copy.trackingStatus = 'Available';
        copy.availabilityStatus = 'Available';
        copy.activeExit = null;
        availableCount++;
      }
      return copy;
    });
    var inReturnedCount = logs.filter(function (l) { return l.status === 'In (Returned)'; }).length;
    var activeCats = (extra && Array.isArray(extra.categories))
      ? extra.categories
      : computeActiveCategories(equipment, extra && extra.customCategories, extra && extra.removedCategories);
    return Object.assign({
      success: true,
      categories: activeCats,
      equipment: enriched,
      logs: logs,
      actionSummary: {
        total: enriched.length,
        available: availableCount,
        exited: exitedCount,
        inReturned: inReturnedCount,
        sentForCalibration: sentCalCount
      }
    }, extra || {});
  }

  /* -------------------- Backend RPC Adapter -------------------- */
  function callGasNative(method, args) {
    return new Promise(function (resolve, reject) {
      var runner = google.script.run
        .withSuccessHandler(function (res) { resolve(res); })
        .withFailureHandler(function (err) { reject(new Error(err && err.message ? err.message : String(err))); });
      runner[method].apply(runner, args || []);
    });
  }

  function callGasHttp(action, payload) {
    var url = getConfiguredGasUrl();
    return fetch(url, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: action, payload: payload || {} })
    }).then(function (r) {
      return r.text().then(function (txt) {
        try {
          return JSON.parse(txt);
        } catch (err) {
          throw new Error('Apps Script returned non-JSON response. Verify the Web App is deployed with "Execute as: Me" and "Who has access: Anyone".');
        }
      });
    });
  }

  var api = {
    login: function (identifier, password) {
      if (isNativeGas()) return callGasNative('loginUser', [identifier, password]);
      if (getConfiguredGasUrl()) return callGasHttp('login', { identifier: identifier, password: password });
      return Promise.resolve({ success: false, error: 'Apps Script Web App URL is not configured.' });
    },

    changePassword: function (identifier, oldPassword, newPassword) {
      if (isNativeGas()) return callGasNative('changePassword', [identifier, oldPassword, newPassword]);
      if (getConfiguredGasUrl()) {
        return callGasHttp('changePassword', {
          identifier: identifier,
          oldPassword: oldPassword,
          newPassword: newPassword
        });
      }
      return Promise.resolve({ success: false, error: 'Apps Script Web App URL is not configured.' });
    },

    requestPasswordReset: function (identifier) {
      if (isNativeGas()) return callGasNative('requestPasswordReset', [identifier]);
      if (getConfiguredGasUrl()) return callGasHttp('requestPasswordReset', { identifier: identifier });
      return Promise.resolve({ success: false, error: 'Apps Script Web App URL is not configured.' });
    },

    confirmPasswordReset: function (identifier, code, newPassword) {
      if (isNativeGas()) return callGasNative('confirmPasswordReset', [identifier, code, newPassword]);
      if (getConfiguredGasUrl()) {
        return callGasHttp('confirmPasswordReset', { identifier: identifier, code: code, newPassword: newPassword });
      }
      return Promise.resolve({ success: false, error: 'Apps Script Web App URL is not configured.' });
    },

    bootstrap: function (token) {
      if (isNativeGas()) return callGasNative('getPortalBootstrap', [token]);
      if (getConfiguredGasUrl()) return callGasHttp('bootstrap', { token: token });
      var store = loadDemoStore();
      return Promise.resolve(computeDerivedBootstrap(store.equipment, store.logs, {
        webAppUrl: getQrBaseUrl(),
        links: null,
        customCategories: store.customCategories,
        removedCategories: store.removedCategories
      }));
    },

    scanInit: function (globalNo, qtyId) {
      if (isNativeGas()) return callGasNative('getScanLoginMeta', [globalNo, qtyId]);
      if (getConfiguredGasUrl()) return callGasHttp('scanInit', { globalNo: globalNo, qtyId: qtyId });

      var store = loadDemoStore();
      var depts = [];
      var seen = {};
      var namesByDept = {};
      var deptSeenNames = {};
      (store.technicians || []).forEach(function (t) {
        var d = String(t.department || '').trim();
        if (!d) return;
        if (!seen[d.toLowerCase()]) {
          seen[d.toLowerCase()] = true;
          depts.push(d);
        }
        if (!namesByDept[d]) { namesByDept[d] = []; deptSeenNames[d] = {}; }
        var uname = String(t.username || t.email || '').trim();
        if (uname && !deptSeenNames[d][uname.toLowerCase()]) {
          deptSeenNames[d][uname.toLowerCase()] = true;
          namesByDept[d].push(uname);
        }
      });
      if (depts.length === 0) {
        depts = ['Department 1'];
        namesByDept['Department 1'] = [];
      }
      return Promise.resolve({
        success: true,
        globalNo: String(globalNo || '').trim(),
        qtyId: String(qtyId || '').trim(),
        departments: depts,
        namesByDept: namesByDept
      });
    },

    technicianLogin: function (payload) {
      var p = payload || {};
      if (isNativeGas()) {
        return callGasNative('loginTechnicianForScan', [p.department, p.identifier, p.password, p.globalNo, p.qtyId]);
      }
      if (getConfiguredGasUrl()) return callGasHttp('technicianLogin', p);

      var store = loadDemoStore();
      var dept = String(p.department || '').trim();
      var idNorm = String(p.identifier || '').trim().toLowerCase();
      var pwd = String(p.password || '');
      if (!dept) return Promise.resolve({ success: false, error: 'Please select a Department.' });
      if (!idNorm || !pwd) return Promise.resolve({ success: false, error: 'Please enter Username / Mail ID and Password.' });

      var techMatch = (store.technicians || []).find(function (t) {
        return String(t.department || '').trim().toLowerCase() === dept.toLowerCase() &&
          ((String(t.username || '').trim().toLowerCase() === idNorm) ||
           (String(t.email || '').trim().toLowerCase() === idNorm)) &&
          String(t.password || '') === pwd;
      });
      if (!techMatch) {
        return Promise.resolve({ success: false, error: 'Invalid Department, Username/Mail ID, or Password.' });
      }
      var techToken = 'local-tech-' + Date.now();
      return api.scanInfo(p.globalNo, p.qtyId, techToken).then(function (st) {
        return {
          success: true,
          techToken: techToken,
          technician: {
            username: techMatch.username || techMatch.email,
            email: techMatch.email || '',
            department: techMatch.department
          },
          scanState: st
        };
      });
    },

    scanInfo: function (globalNo, qtyId, techToken) {
      if (isNativeGas()) return callGasNative('getScanEquipmentDetails', [globalNo, qtyId]);
      if (getConfiguredGasUrl()) {
        return callGasHttp('scanInfo', {
          globalNo: globalNo,
          qtyId: qtyId,
          techToken: techToken || appState.scanContext.techToken || '',
          token: (appState.session && appState.session.token) || ''
        });
      }

      var store = loadDemoStore();
      var gStr = String(globalNo || '').trim();
      var idStr = String(qtyId || '').trim();
      var match = null;
      if (gStr) {
        match = store.equipment.find(function (e) { return String(e.globalNo) === gStr; }) || null;
      }
      if (!match && idStr) {
        var cands = store.equipment.filter(function (e) { return String(e.qtyId).toLowerCase() === idStr.toLowerCase(); });
        if (cands.length === 1) match = cands[0];
        else if (cands.length > 1) {
          return Promise.resolve({
            success: true,
            ambiguous: true,
            matches: cands,
            serverNowDisplay: formatDisplayDateTime(new Date()),
            serverNowIso: new Date().toISOString()
          });
        }
      }
      if (!match) {
        return Promise.resolve({ success: false, error: 'Equipment not found for Global #' + gStr + ' / ID "' + idStr + '".' });
      }
      var history = store.logs.filter(function (l) { return String(l.globalNo) === String(match.globalNo); });
      var openExit = history.find(function (l) { return l.status === 'Exited'; }) || null;
      return Promise.resolve({
        success: true,
        ambiguous: false,
        equipment: match,
        openExit: openExit,
        recentHistory: history.slice(0, 8),
        serverNowDisplay: formatDisplayDateTime(new Date()),
        serverNowIso: new Date().toISOString()
      });
    },

    submitScan: function (payload) {
      if (isNativeGas()) return callGasNative('submitScanMovement', [payload]);
      if (getConfiguredGasUrl()) return callGasHttp('submitScan', payload);

      var store = loadDemoStore();
      var eq = store.equipment.find(function (e) { return String(e.globalNo) === String(payload.globalNo); });
      if (!eq) return Promise.resolve({ success: false, error: 'Equipment not found.' });
      var entryName = String(payload.name || '').trim();
      if (!entryName) return Promise.resolve({ success: false, error: 'Technician login required.' });

      var now = new Date();
      var nowDisp = formatDisplayDateTime(now);
      var nowIso = now.toISOString();
      var openIdx = store.logs.findIndex(function (l) { return String(l.globalNo) === String(eq.globalNo) && l.status === 'Exited'; });

      if (openIdx === -1) {
        var seq = store.logs.length + 1;
        var trackId = 'TRK-' + ('0000' + seq).slice(-4);
        var entry = {
          trackId: trackId,
          globalNo: String(eq.globalNo),
          category: eq.category,
          model: eq.model,
          qtyId: eq.qtyId,
          exitName: payload.name,
          exitDateTime: nowDisp,
          exitRemarks: payload.remarks || '',
          exitPhotoUrl: payload.photoBase64 || '',
          exitWorkerPhotoUrl: payload.workerPhotoBase64 || '',
          inName: '',
          inDateTime: '',
          inRemarks: '',
          inPhotoUrl: '',
          inWorkerPhotoUrl: '',
          status: 'Exited',
          exitIso: nowIso,
          inIso: ''
        };
        store.logs.unshift(entry);
        eq._origLoc = eq._origLoc || eq.currentLocation || 'MSE';
        eq.currentLocation = 'Out - ' + payload.name;
        saveDemoStore(store);
        return api.scanInfo(eq.globalNo, eq.qtyId).then(function (st) {
          return { success: true, mode: 'EXIT', trackId: trackId, timestampDisplay: nowDisp, scanState: st };
        });
      } else {
        var openRow = store.logs[openIdx];
        openRow.inName = payload.name;
        openRow.inDateTime = nowDisp;
        openRow.inRemarks = payload.remarks || '';
        openRow.inPhotoUrl = payload.photoBase64 || '';
        openRow.inWorkerPhotoUrl = payload.workerPhotoBase64 || '';
        openRow.status = 'In (Returned)';
        openRow.inIso = nowIso;
        eq.currentLocation = eq._origLoc || 'MSE';
        saveDemoStore(store);
        return api.scanInfo(eq.globalNo, eq.qtyId).then(function (st) {
          return { success: true, mode: 'IN', trackId: openRow.trackId, timestampDisplay: nowDisp, scanState: st };
        });
      }
    },

    saveEquipment: function (token, record) {
      if (isNativeGas()) return callGasNative('saveEquipmentRecord', [token, record]);
      if (getConfiguredGasUrl()) return callGasHttp('saveEquipment', { token: token, record: record });

      var store = loadDemoStore();
      var idx = record.globalNo ? store.equipment.findIndex(function (e) { return String(e.globalNo) === String(record.globalNo); }) : -1;
      var savedGlobal = record.globalNo;
      if (idx !== -1) {
        store.equipment[idx] = Object.assign({}, store.equipment[idx], record);
      } else {
        var maxG = store.equipment.reduce(function (m, e) { return Math.max(m, Number(e.globalNo) || 0); }, 0);
        var maxCat = store.equipment
          .filter(function (e) { return e.category === record.category; })
          .reduce(function (m, e) { return Math.max(m, Number(e.catSNo) || 0); }, 0);
        savedGlobal = String(maxG + 1);
        store.equipment.push(Object.assign({}, record, {
          globalNo: savedGlobal,
          catSNo: String(maxCat + 1)
        }));
      }
      if (record.trackingStatus) {
        var openIdx = store.logs.findIndex(function (l) { return String(l.globalNo) === String(savedGlobal) && l.status === 'Exited'; });
        var eqRef = store.equipment.find(function (e) { return String(e.globalNo) === String(savedGlobal); });
        var now = new Date();
        var isExitStatus = (record.trackingStatus === 'Unavailable' || record.trackingStatus === 'Exited');
        if (isExitStatus && openIdx === -1 && eqRef) {
          var exitLoc = String(eqRef.currentLocation || '').trim() || 'MSE';
          var exitPerson = /^out\s*-\s*/i.test(exitLoc)
            ? exitLoc.replace(/^out\s*-\s*/i, '').trim()
            : (exitLoc !== 'MSE' ? exitLoc : 'Admin Update');
          store.logs.unshift({
            trackId: 'TRK-' + ('0000' + (store.logs.length + 1)).slice(-4),
            globalNo: String(savedGlobal),
            category: eqRef.category,
            model: eqRef.model,
            qtyId: eqRef.qtyId,
            exitName: exitPerson,
            exitDateTime: formatDisplayDateTime(now),
            exitRemarks: record.remark || 'Marked Unavailable via Edit Equipment',
            exitPhotoUrl: '',
            exitWorkerPhotoUrl: '',
            inName: '',
            inDateTime: '',
            inRemarks: '',
            inPhotoUrl: '',
            inWorkerPhotoUrl: '',
            status: 'Exited',
            exitIso: now.toISOString(),
            inIso: ''
          });
          eqRef._origLoc = exitLoc === 'MSE' ? 'MSE' : exitLoc;
          if (exitLoc === 'MSE') eqRef.currentLocation = 'Out - ' + exitPerson;
        } else if (!isExitStatus && openIdx !== -1) {
          store.logs[openIdx].inName = 'Admin Update';
          store.logs[openIdx].inDateTime = formatDisplayDateTime(now);
          store.logs[openIdx].inRemarks = record.remark || ('Marked ' + record.trackingStatus + ' via Edit Equipment');
          store.logs[openIdx].status = 'In (Returned)';
          store.logs[openIdx].inIso = now.toISOString();
          if (eqRef && /^out\s*-/i.test(String(eqRef.currentLocation || ''))) {
            eqRef.currentLocation = eqRef._origLoc || 'MSE';
          }
        }
      }
      if (record.category) {
        var catLow = String(record.category).trim().toLowerCase();
        store.removedCategories = (store.removedCategories || []).filter(function (c) {
          return String(c || '').trim().toLowerCase() !== catLow;
        });
        var baseSeedCats = (window.MASTERSCAN_SEED && window.MASTERSCAN_SEED.categories) || [];
        var inSeedCat = baseSeedCats.some(function (c) { return c.toLowerCase() === catLow; });
        if (!inSeedCat) {
          store.customCategories = store.customCategories || [];
          if (store.customCategories.every(function (c) { return String(c || '').trim().toLowerCase() !== catLow; })) {
            store.customCategories.push(String(record.category).trim());
          }
        }
      }
      saveDemoStore(store);
      return Promise.resolve({ success: true });
    },

    removeCategory: function (token, payload) {
      var p = payload || {};
      if (isNativeGas()) return callGasNative('removeEquipmentCategory', [token, p]);
      if (getConfiguredGasUrl()) {
        return callGasHttp('removeCategory', {
          token: token,
          categoryName: p.categoryName,
          actionOnItems: p.actionOnItems,
          targetCategory: p.targetCategory
        });
      }

      var store = loadDemoStore();
      var catName = String(p.categoryName || '').trim();
      if (!catName) return Promise.resolve({ success: false, error: 'Equipment Category name is required.' });
      var catNorm = catName.toLowerCase();
      var actionOnItems = String(p.actionOnItems || 'reassign').trim().toLowerCase();
      var targetCat = String(p.targetCategory || '').trim();

      var matching = store.equipment.filter(function (e) {
        return String(e.category || '').trim().toLowerCase() === catNorm;
      });
      if (matching.length > 0) {
        if (actionOnItems === 'reassign') {
          if (!targetCat) return Promise.resolve({ success: false, error: 'Please select a target category.' });
          if (targetCat.toLowerCase() === catNorm) {
            return Promise.resolve({ success: false, error: 'Target category must be different from removed category.' });
          }
          var targetNorm = targetCat.toLowerCase();
          var maxCatSNo = store.equipment.reduce(function (m, e) {
            return String(e.category || '').trim().toLowerCase() === targetNorm
              ? Math.max(m, Number(e.catSNo) || 0)
              : m;
          }, 0);
          store.equipment.forEach(function (e) {
            if (String(e.category || '').trim().toLowerCase() === catNorm) {
              maxCatSNo += 1;
              e.category = targetCat;
              e.catSNo = String(maxCatSNo);
            }
          });
          store.removedCategories = (store.removedCategories || []).filter(function (c) {
            return String(c || '').trim().toLowerCase() !== targetNorm;
          });
          var seedCats = (window.MASTERSCAN_SEED && window.MASTERSCAN_SEED.categories) || [];
          if (!seedCats.some(function (c) { return c.toLowerCase() === targetNorm; })) {
            store.customCategories = store.customCategories || [];
            if (store.customCategories.every(function (c) { return String(c || '').trim().toLowerCase() !== targetNorm; })) {
              store.customCategories.push(targetCat);
            }
          }
        } else if (actionOnItems === 'delete') {
          var removedGlobals = {};
          matching.forEach(function (e) { removedGlobals[String(e.globalNo)] = true; });
          store.equipment = store.equipment.filter(function (e) {
            return String(e.category || '').trim().toLowerCase() !== catNorm;
          });
          var now = new Date();
          store.logs.forEach(function (l) {
            if (removedGlobals[String(l.globalNo)] && l.status === 'Exited') {
              l.inName = 'Admin Update';
              l.inDateTime = formatDisplayDateTime(now);
              l.inRemarks = 'Removed with category "' + catName + '"';
              l.status = 'Removed';
              l.inIso = now.toISOString();
            }
          });
        } else {
          return Promise.resolve({ success: false, error: 'Unsupported item handling option.' });
        }
      }

      store.customCategories = (store.customCategories || []).filter(function (c) {
        return String(c || '').trim().toLowerCase() !== catNorm;
      });
      var seedList = (window.MASTERSCAN_SEED && window.MASTERSCAN_SEED.categories) || [];
      var canonicalSeed = seedList.find(function (c) { return c.toLowerCase() === catNorm; });
      if (canonicalSeed) {
        store.removedCategories = store.removedCategories || [];
        if (store.removedCategories.indexOf(canonicalSeed) === -1) {
          store.removedCategories.push(canonicalSeed);
        }
      }
      saveDemoStore(store);
      return Promise.resolve({ success: true, removedCategory: catName, affectedItems: matching.length });
    },

    saveWebAppUrl: function (token, url) {
      if (isNativeGas()) return callGasNative('saveCustomWebAppUrl', [token, url]);
      var clean = String(url || '').trim().replace(/\/+$/, '');
      if (clean) localStorage.setItem(STORAGE_KEYS.QR_BASE_URL, clean);
      else localStorage.removeItem(STORAGE_KEYS.QR_BASE_URL);
      return Promise.resolve({ success: true, webAppUrl: clean });
    },

    syncDrive: function (token) {
      if (isNativeGas()) return callGasNative('setupMasterscanEnvironment', []);
      if (getConfiguredGasUrl()) return callGasHttp('syncDrive', { token: token });
      return Promise.resolve({ success: true, localOnly: true });
    },

    getDriveImageDataUrl: function (url) {
      if (isNativeGas()) return callGasNative('getDriveImageDataUrl', [url]);
      if (getConfiguredGasUrl()) return callGasHttp('getImage', { url: url });
      return Promise.resolve({ success: false });
    }
  };

  /* -------------------- Initialization & Routing -------------------- */
  document.addEventListener('DOMContentLoaded', function () {
    updateModeIndicators();
    wireGlobalListeners();

    var urlParams = new URLSearchParams(window.location.search);
    var pageParam = (window.GAS_CONFIG && window.GAS_CONFIG.initialPage) || urlParams.get('page') || '';
    var gParam = (window.GAS_CONFIG && window.GAS_CONFIG.initialGlobalNo) || urlParams.get('g') || '';
    var idParam = (window.GAS_CONFIG && window.GAS_CONFIG.initialQtyId) || urlParams.get('id') || '';

    if (pageParam === 'scan' || (!pageParam && (gParam || idParam))) {
      openScanScreen(gParam, idParam);
      return;
    }

    var savedSession = null;
    try {
      savedSession = JSON.parse(sessionStorage.getItem(STORAGE_KEYS.SESSION) || 'null');
    } catch (e) {}

    if (savedSession && savedSession.token) {
      appState.session = savedSession;
      loadPortalAndShow();
    } else {
      showLoginScreen();
    }
  });

  function updateModeIndicators() {
    if (isNativeGas()) {
      appState.mode = 'gas-native';
    } else if (getConfiguredGasUrl()) {
      appState.mode = 'gas-api';
    } else {
      appState.mode = 'local';
    }
  }

  function showLoginScreen() {
    $('loginView').classList.remove('hidden');
    $('portalView').classList.add('hidden');
    $('scanView').classList.add('hidden');
  }

  function loadPortalAndShow() {
    $('loginView').classList.add('hidden');
    $('scanView').classList.add('hidden');
    $('portalView').classList.remove('hidden');

    $('currentUserPill').textContent = 'User: ' + ((appState.session && appState.session.user && appState.session.user.username) || 'User');

    refreshPortalData();
  }

  function refreshPortalData() {
    var token = appState.session ? appState.session.token : '';
    return api.bootstrap(token).then(function (res) {
      if (!res || !res.success) {
        if (res && res.error && res.error.toLowerCase().indexOf('session') !== -1) {
          sessionStorage.removeItem(STORAGE_KEYS.SESSION);
          appState.session = null;
          showLoginScreen();
          showLoginError(res.error);
          return;
        }
        alert((res && res.error) || 'Failed to load equipment data.');
        return;
      }
      appState.equipment = res.equipment || [];
      appState.categories = Array.isArray(res.categories) ? res.categories : [];
      appState.logs = res.logs || [];
      appState.actionSummary = res.actionSummary || appState.actionSummary;
      if (isNativeGas() && res.webAppUrl) appState.webAppUrl = res.webAppUrl;
      appState.links = res.links || null;

      populateCategoryDropdowns();
      renderAllPortalViews();
    }).catch(function (err) {
      if (String(err.message || '').toLowerCase().indexOf('session') !== -1) {
        sessionStorage.removeItem(STORAGE_KEYS.SESSION);
        appState.session = null;
        showLoginScreen();
        showLoginError(err.message);
      } else {
        alert('Error loading data: ' + err.message);
      }
    });
  }

  function showLoginError(msg) {
    if ($('loginSuccess')) $('loginSuccess').classList.add('hidden');
    var box = $('loginError');
    box.textContent = msg;
    box.classList.remove('hidden');
  }

  function showLoginSuccess(msg) {
    $('loginError').classList.add('hidden');
    var box = $('loginSuccess');
    if (!box) return;
    box.textContent = msg;
    box.classList.remove('hidden');
  }

  function showAuthModalAlert(boxId, isOk, msg) {
    var box = $(boxId);
    if (!box) return;
    box.className = 'alert ' + (isOk ? 'alert-success' : 'alert-error');
    box.textContent = msg;
    box.classList.remove('hidden');
  }

  /* -------------------- Event Wiring -------------------- */
  function wireGlobalListeners() {
    document.querySelectorAll('[data-toggle-password]').forEach(function (eyeBtn) {
      eyeBtn.addEventListener('click', function () {
        var targetId = eyeBtn.getAttribute('data-toggle-password');
        var inputEl = $(targetId);
        if (!inputEl) return;
        var nextType = inputEl.type === 'password' ? 'text' : 'password';
        inputEl.type = nextType;
      });
    });

    $('loginForm').addEventListener('submit', function (e) {
      e.preventDefault();
      $('loginError').classList.add('hidden');
      if ($('loginSuccess')) $('loginSuccess').classList.add('hidden');

      var identifier = $('loginIdentifier').value.trim();
      var password = $('loginPassword').value;
      var btn = $('loginSubmitBtn');
      var labelSpan = btn.querySelector('span');
      btn.disabled = true;
      if (labelSpan) labelSpan.textContent = 'Signing in...';

      api.login(identifier, password).then(function (res) {
        btn.disabled = false;
        if (labelSpan) labelSpan.textContent = 'Sign In';
        if (!res || !res.success) {
          showLoginError((res && res.error) || 'Login failed.');
          return;
        }
        appState.session = { token: res.token, user: res.user };
        sessionStorage.setItem(STORAGE_KEYS.SESSION, JSON.stringify(appState.session));
        loadPortalAndShow();
      }).catch(function (err) {
        btn.disabled = false;
        if (labelSpan) labelSpan.textContent = 'Sign In';
        showLoginError(err.message || 'Login request failed.');
      });
    });

    $('openChangePwdBtn').addEventListener('click', function () {
      $('changePwdForm').reset();
      $('changePwdAlert').className = 'alert hidden';
      if ($('loginIdentifier').value.trim()) {
        $('cpIdentifier').value = $('loginIdentifier').value.trim();
      }
      showModal('changePwdModal');
      setTimeout(function () { $('cpIdentifier').focus(); }, 60);
    });

    $('changePwdForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var idVal = $('cpIdentifier').value.trim();
      var oldPwd = $('cpOldPassword').value;
      var newPwd = $('cpNewPassword').value;
      var confPwd = $('cpConfirmPassword').value;

      if (newPwd !== confPwd) {
        showAuthModalAlert('changePwdAlert', false, 'New password and confirm password do not match.');
        return;
      }
      if (newPwd.length < 4) {
        showAuthModalAlert('changePwdAlert', false, 'New password must be at least 4 characters.');
        return;
      }

      var btn = $('changePwdSubmitBtn');
      btn.disabled = true;
      btn.textContent = 'Updating...';
      api.changePassword(idVal, oldPwd, newPwd).then(function (res) {
        btn.disabled = false;
        btn.textContent = 'Update';
        if (!res || !res.success) {
          showAuthModalAlert('changePwdAlert', false, (res && res.error) || 'Could not update password.');
          return;
        }
        hideModal('changePwdModal');
        showLoginSuccess(res.message || 'Password updated successfully.');
        $('loginIdentifier').value = idVal;
        $('loginPassword').value = '';
      }).catch(function (err) {
        btn.disabled = false;
        btn.textContent = 'Update';
        showAuthModalAlert('changePwdAlert', false, err.message || 'Password update failed.');
      });
    });

    $('openForgotPwdBtn').addEventListener('click', function () {
      $('forgotRequestForm').reset();
      $('forgotConfirmForm').reset();
      $('forgotRequestForm').classList.remove('hidden');
      $('forgotConfirmForm').classList.add('hidden');
      $('forgotPwdAlert').className = 'alert hidden';
      if ($('loginIdentifier').value.trim()) {
        $('fpIdentifier').value = $('loginIdentifier').value.trim();
      }
      showModal('forgotPwdModal');
      setTimeout(function () { $('fpIdentifier').focus(); }, 60);
    });

    $('forgotRequestForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var idVal = $('fpIdentifier').value.trim();
      var btn = $('fpSendCodeBtn');
      btn.disabled = true;
      btn.textContent = 'Sending...';
      api.requestPasswordReset(idVal).then(function (res) {
        btn.disabled = false;
        btn.textContent = 'Send Reset Code';
        if (!res || !res.success) {
          showAuthModalAlert('forgotPwdAlert', false, (res && res.error) || 'Could not send reset code.');
          return;
        }
        showAuthModalAlert('forgotPwdAlert', true, res.message || 'Verification code sent.');
        $('forgotRequestForm').classList.add('hidden');
        $('forgotConfirmForm').classList.remove('hidden');
      }).catch(function (err) {
        btn.disabled = false;
        btn.textContent = 'Send Reset Code';
        showAuthModalAlert('forgotPwdAlert', false, err.message || 'Request failed.');
      });
    });

    $('forgotConfirmForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var idVal = $('fpIdentifier').value.trim();
      var codeVal = $('fpResetCode').value.trim();
      var newPwd = $('fpNewPassword').value;
      var confPwd = $('fpConfirmPassword').value;

      if (newPwd !== confPwd) {
        showAuthModalAlert('forgotPwdAlert', false, 'New password and confirm password do not match.');
        return;
      }
      if (newPwd.length < 4) {
        showAuthModalAlert('forgotPwdAlert', false, 'New password must be at least 4 characters.');
        return;
      }

      var btn = $('fpConfirmBtn');
      btn.disabled = true;
      btn.textContent = 'Resetting...';
      api.confirmPasswordReset(idVal, codeVal, newPwd).then(function (res) {
        btn.disabled = false;
        btn.textContent = 'Reset Password';
        if (!res || !res.success) {
          showAuthModalAlert('forgotPwdAlert', false, (res && res.error) || 'Reset failed.');
          return;
        }
        hideModal('forgotPwdModal');
        showLoginSuccess(res.message || 'Password reset successfully.');
        $('loginIdentifier').value = idVal;
        $('loginPassword').value = '';
      }).catch(function (err) {
        btn.disabled = false;
        btn.textContent = 'Reset Password';
        showAuthModalAlert('forgotPwdAlert', false, err.message || 'Reset failed.');
      });
    });

    $('logoutBtn').addEventListener('click', function () {
      sessionStorage.removeItem(STORAGE_KEYS.SESSION);
      appState.session = null;
      showLoginScreen();
    });

    // Tab switching
    document.querySelectorAll('.nav-tab').forEach(function (tabBtn) {
      tabBtn.addEventListener('click', function () {
        switchTab(tabBtn.getAttribute('data-tab'));
      });
    });

    // Master list filters
    $('masterSearch').addEventListener('input', renderMasterTable);
    $('masterCatFilter').addEventListener('change', renderMasterTable);
    $('masterStatusFilter').addEventListener('change', renderMasterTable);
    $('masterResetBtn').addEventListener('click', function () {
      $('masterSearch').value = '';
      $('masterCatFilter').value = '';
      $('masterStatusFilter').value = '';
      renderMasterTable();
    });

    // Track filters
    ['trackDateFrom', 'trackDateTo', 'trackNameFilter', 'trackEquipFilter', 'trackStatusFilter'].forEach(function (id) {
      $(id).addEventListener('input', renderTrackTable);
      $(id).addEventListener('change', renderTrackTable);
    });
    $('trackResetBtn').addEventListener('click', function () {
      $('trackDateFrom').value = '';
      $('trackDateTo').value = '';
      $('trackNameFilter').value = '';
      $('trackEquipFilter').value = '';
      $('trackStatusFilter').value = '';
      renderTrackTable();
    });
    $('refreshTrackBtn').addEventListener('click', refreshPortalData);
    $('exportTrackCsvBtn').addEventListener('click', exportFilteredTracksCsv);

    // Action KPI cards
    document.querySelectorAll('.kpi-card').forEach(function (card) {
      card.addEventListener('click', function () {
        appState.currentActionView = card.getAttribute('data-action-view');
        document.querySelectorAll('.kpi-card').forEach(function (c) { c.classList.remove('active'); });
        card.classList.add('active');
        renderActionDetailTable();
      });
    });
    $('actionSearchInput').addEventListener('input', renderActionDetailTable);

    // QR Modals & Equipment Modal
    $('downloadSingleQrBtn').addEventListener('click', function () {
      if (!appState.selectedQrEquip) return;
      downloadEquipmentQrPng(appState.selectedQrEquip);
    });
    $('openScanFromModalBtn').addEventListener('click', function () {
      if (!appState.selectedQrEquip) return;
      var eq = appState.selectedQrEquip;
      hideModal('qrModal');
      openScanScreen(eq.globalNo, eq.qtyId);
    });
    $('editFromQrModalBtn').addEventListener('click', function () {
      if (!appState.selectedQrEquip) return;
      var eq = appState.selectedQrEquip;
      hideModal('qrModal');
      openEquipmentModal(eq);
    });

    $('viewAllQrBtn').addEventListener('click', openAllQrModal);
    $('allQrSearch').addEventListener('input', renderAllQrGrid);
    $('allQrCatFilter').addEventListener('change', renderAllQrGrid);
    if ($('printAllQrBtn')) {
      $('printAllQrBtn').addEventListener('click', function () { window.print(); });
    }

    $('addEquipmentBtn').addEventListener('click', function () { openEquipmentModal(null); });
    $('eqCategory').addEventListener('change', function () { toggleNewCategoryInput(true); });
    $('equipForm').addEventListener('submit', handleSaveEquipmentSubmit);
    $('removeCatForm').addEventListener('submit', handleRemoveCategorySubmit);
    $('rmCatActReassign').addEventListener('change', updateRemoveCategoryChoiceUi);
    $('rmCatActDelete').addEventListener('change', updateRemoveCategoryChoiceUi);

    // Quick scan modal
    $('openQuickScanBtn').addEventListener('click', function () {
      $('quickScanInput').value = '';
      $('quickScanMatches').innerHTML = '';
      showModal('quickScanModal');
      setTimeout(function () { $('quickScanInput').focus(); }, 60);
    });
    $('quickScanGoBtn').addEventListener('click', handleQuickScanLookup);
    $('quickScanInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); handleQuickScanLookup(); }
    });

    // Scan back to portal button
    $('scanBackToPortalBtn').addEventListener('click', function () {
      stopScanCameraStream();
      if (appState.scanContext.timerId) {
        clearInterval(appState.scanContext.timerId);
        appState.scanContext.timerId = null;
      }
      if (!isNativeGas() && window.history && window.history.replaceState) {
        var cleanUrl = window.location.pathname;
        window.history.replaceState({}, '', cleanUrl);
      }
      if (appState.session && appState.session.token) {
        loadPortalAndShow();
      } else {
        showLoginScreen();
      }
    });

    // Modal close buttons
    document.querySelectorAll('[data-close-modal]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        hideModal(btn.getAttribute('data-close-modal'));
      });
    });
    document.querySelectorAll('.modal-backdrop').forEach(function (backdrop) {
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop) backdrop.classList.add('hidden');
      });
    });
  }

  function switchTab(tabName) {
    appState.currentTab = tabName;
    document.querySelectorAll('.nav-tab').forEach(function (t) {
      t.classList.toggle('active', t.getAttribute('data-tab') === tabName);
    });
    document.querySelectorAll('.tab-section').forEach(function (sec) {
      sec.classList.toggle('hidden', sec.id !== 'tab-' + tabName);
    });
  }

  function getDisplayCategories() {
    var cats = [];
    var seen = {};
    var base = Array.isArray(appState.categories)
      ? appState.categories
      : ((window.MASTERSCAN_SEED && window.MASTERSCAN_SEED.categories) || []);
    base.concat(appState.equipment.map(function (e) { return e.category; })).forEach(function (c) {
      var clean = String(c || '').trim();
      var key = clean.toLowerCase();
      if (clean && !seen[key]) { seen[key] = true; cats.push(clean); }
    });
    return cats;
  }

  function populateCategoryDropdowns() {
    var prevMasterCat = $('masterCatFilter').value;
    var prevQrCat = $('allQrCatFilter').value;
    var cats = getDisplayCategories();
    appState.allCategories = cats;

    var optionsHtml = '<option value="">All Categories</option>' + cats.map(function (c) {
      return '<option value="' + escHtml(c) + '">' + escHtml(c) + '</option>';
    }).join('');

    $('masterCatFilter').innerHTML = optionsHtml;
    $('allQrCatFilter').innerHTML = optionsHtml;
    $('masterCatFilter').value = (prevMasterCat && cats.indexOf(prevMasterCat) !== -1) ? prevMasterCat : '';
    $('allQrCatFilter').value = (prevQrCat && cats.indexOf(prevQrCat) !== -1) ? prevQrCat : '';
    $('eqCategory').innerHTML = cats.map(function (c) {
      return '<option value="' + escHtml(c) + '">' + escHtml(c) + '</option>';
    }).join('') + '<option value="__OTHER__">+ Other (Add New Category)</option>';
  }

  function toggleNewCategoryInput(shouldFocus) {
    var isOther = $('eqCategory').value === '__OTHER__';
    $('eqNewCategoryWrap').classList.toggle('hidden', !isOther);
    $('eqNewCategory').required = isOther;
    if (!isOther) {
      $('eqNewCategory').value = '';
    } else if (shouldFocus) {
      setTimeout(function () { $('eqNewCategory').focus(); }, 40);
    }
  }

  function renderAllPortalViews() {
    renderMasterTable();
    renderTrackTable();
    renderActionTab();
    renderSummaryAndCalibration();
  }

  function getEquipmentAvailability(eq) {
    if (!eq) return 'Available';
    if (eq.availabilityStatus === 'Unavailable' || eq.availabilityStatus === 'Available') {
      return eq.availabilityStatus;
    }
    return (eq.activeExit || eq.trackingStatus === 'Exited' || eq.trackingStatus === 'Unavailable')
      ? 'Unavailable'
      : 'Available';
  }

  /* -------------------- Master Equipment List + QR -------------------- */
  function renderMasterTable() {
    var q = ($('masterSearch').value || '').trim().toLowerCase();
    var cat = $('masterCatFilter').value;
    var stFilter = $('masterStatusFilter').value;

    var filtered = appState.equipment.filter(function (eq) {
      if (cat && eq.category !== cat) return false;
      if (stFilter && getEquipmentAvailability(eq) !== stFilter) {
        return false;
      }
      if (q) {
        var hay = [eq.globalNo, eq.category, eq.model, eq.qtyId, eq.currentLocation, eq.remark].join(' ').toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });

    $('masterCountInfo').textContent = 'Showing ' + filtered.length + ' of ' + appState.equipment.length + ' equipment records';

    var tbody = $('masterTableBody');
    if (filtered.length === 0) {
      tbody.innerHTML = '<tr><td colspan="13" style="text-align:center;padding:24px;color:var(--text-muted);">No matching equipment records found.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered.map(function (eq) {
      var statusBadge = renderMasterStatusBadge(eq);
      var remarkHtml = eq.remark
        ? (eq.remark.toLowerCase().indexOf('sent for calibration') !== -1
            ? '<span class="badge badge-cal">' + escHtml(eq.remark) + '</span>'
            : '<span style="font-size:12px;color:#806000;">' + escHtml(eq.remark) + '</span>')
        : '';
      return '<tr class="clickable-row" data-global-no="' + escHtml(eq.globalNo) + '">' +
        '<td style="text-align:center;font-weight:700;">' + escHtml(eq.globalNo) + '</td>' +
        '<td>' + escHtml(eq.category) + '</td>' +
        '<td style="text-align:center;">' + escHtml(eq.catSNo) + '</td>' +
        '<td style="min-width:220px;"><strong>' + escHtml(eq.model) + '</strong></td>' +
        '<td class="mono">' + escHtml(eq.qtyId) + '</td>' +
        '<td>' + escHtml(eq.calibrationDate) + '</td>' +
        '<td>' + escHtml(eq.dueDate) + '</td>' +
        '<td>' + escHtml(eq.verificationCheck) + '</td>' +
        '<td>' + escHtml(eq.maintenance) + '</td>' +
        '<td>' + escHtml(eq.currentLocation) + '</td>' +
        '<td>' + remarkHtml + '</td>' +
        '<td>' + statusBadge + '</td>' +
        '<td><button class="btn btn-outline btn-sm row-qr-btn" type="button">QR</button></td>' +
      '</tr>';
    }).join('');

    tbody.querySelectorAll('tr.clickable-row').forEach(function (tr) {
      tr.addEventListener('click', function () {
        var g = tr.getAttribute('data-global-no');
        var eq = appState.equipment.find(function (item) { return String(item.globalNo) === String(g); });
        if (eq) openSingleQrModal(eq);
      });
    });
  }

  function renderMasterStatusBadge(eq) {
    return getEquipmentAvailability(eq) === 'Unavailable'
      ? '<span class="badge badge-danger">Unavailable</span>'
      : '<span class="badge badge-available">Available</span>';
  }

  function renderStatusBadge(status) {
    if (status === 'Exited' || status === 'Unavailable' || status === 'Removed') {
      return '<span class="badge badge-danger">Unavailable</span>';
    }
    return '<span class="badge badge-available">Available</span>';
  }

  function openSingleQrModal(eq) {
    appState.selectedQrEquip = eq;
    var scanUrl = buildScanUrl(eq);
    $('qrModalTitle').textContent = 'QR Code — Global #' + eq.globalNo + (eq.qtyId ? (' (' + eq.qtyId + ')') : '');
    $('qrMetaCategory').textContent = eq.category;
    $('qrMetaModel').textContent = eq.model;
    $('qrMetaQtyId').textContent = eq.qtyId || '-';
    $('qrUrlCaption').textContent = 'QR Link: ' + scanUrl;

    var canvas = $('qrModalCanvas');
    window.MasterscanQR.renderQRToCanvas(canvas, scanUrl, { size: 240, quiet: 4, dark: '#0B1D3A', light: '#FFFFFF' });
    showModal('qrModal');
  }

  function downloadEquipmentQrPng(eq) {
    var scanUrl = buildScanUrl(eq);
    var labelCanvas = window.MasterscanQR.createEquipmentLabelCanvas(eq, scanUrl);
    var link = document.createElement('a');
    var safeId = String(eq.qtyId || 'NOID').replace(/[^A-Za-z0-9_-]/g, '_');
    link.download = 'QR_' + safeId + '_Global-' + eq.globalNo + '.png';
    link.href = labelCanvas.toDataURL('image/png');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  function openAllQrModal() {
    $('allQrSearch').value = '';
    $('allQrCatFilter').value = '';
    showModal('allQrModal');
    renderAllQrGrid();
  }

  function renderAllQrGrid() {
    var q = ($('allQrSearch').value || '').trim().toLowerCase();
    var cat = $('allQrCatFilter').value;
    var items = appState.equipment.filter(function (eq) {
      if (cat && eq.category !== cat) return false;
      if (q) {
        var hay = [eq.globalNo, eq.category, eq.model, eq.qtyId].join(' ').toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });

    var grid = $('allQrGrid');
    grid.innerHTML = '';
    if (items.length === 0) {
      grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:24px;color:var(--text-muted);">No matching equipment QR labels.</div>';
      return;
    }

    items.forEach(function (eq) {
      var card = document.createElement('div');
      card.className = 'qr-grid-card';

      var canvas = document.createElement('canvas');
      window.MasterscanQR.renderQRToCanvas(canvas, buildScanUrl(eq), { size: 170, quiet: 3 });

      var meta = document.createElement('div');
      meta.className = 'qr-meta-below';
      meta.style.fontSize = '12px';
      meta.innerHTML =
        '<div class="qr-meta-row"><strong>Equipment Category:</strong>' + escHtml(eq.category) + '</div>' +
        '<div class="qr-meta-row"><strong>Machine / Equipment / Model:</strong>' + escHtml(eq.model) + '</div>' +
        '<div class="qr-meta-row"><strong>Qty / ID No.:</strong><span class="mono">' + escHtml(eq.qtyId) + '</span> <span style="color:var(--text-muted);">(#' + escHtml(eq.globalNo) + ')</span></div>';

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-outline btn-sm no-print';
      btn.style.width = '100%';
      btn.style.marginTop = '8px';
      btn.textContent = 'Download PNG';
      btn.addEventListener('click', function () { downloadEquipmentQrPng(eq); });

      card.appendChild(canvas);
      card.appendChild(meta);
      card.appendChild(btn);
      grid.appendChild(card);
    });
  }

  function openEquipmentModal(eq) {
    $('equipModalTitle').textContent = eq ? ('Edit Equipment — Global #' + eq.globalNo) : 'Add New Equipment';
    $('eqGlobalNo').value = eq ? eq.globalNo : '';
    $('eqCategory').value = eq ? eq.category : ($('eqCategory').options[0] ? $('eqCategory').options[0].value : '');
    $('eqNewCategory').value = '';
    toggleNewCategoryInput(false);
    $('eqModel').value = eq ? eq.model : '';
    $('eqQtyId').value = eq ? eq.qtyId : '';
    $('eqLocation').value = eq ? (eq.currentLocation || 'MSE') : 'MSE';
    $('eqCalDate').value = eq ? (eq.calibrationDate || '') : '';
    $('eqDueDate').value = eq ? (eq.dueDate || '') : '';
    $('eqVerification').value = eq ? (eq.verificationCheck || 'Before use') : 'Before use';
    $('eqMaintenance').value = eq ? (eq.maintenance || 'Monthly') : 'Monthly';
    $('eqStatus').value = eq ? getEquipmentAvailability(eq) : 'Available';
    $('eqRemark').value = eq ? (eq.remark || '') : '';
    showModal('equipModal');
  }

  function handleSaveEquipmentSubmit(e) {
    e.preventDefault();
    var categoryVal = $('eqCategory').value;
    if (categoryVal === '__OTHER__') {
      var customCat = ($('eqNewCategory').value || '').trim();
      if (!customCat) {
        alert('Please enter the new Equipment Category name.');
        $('eqNewCategory').focus();
        return;
      }
      var existingMatch = (appState.allCategories || []).find(function (c) {
        return c.toLowerCase() === customCat.toLowerCase();
      });
      categoryVal = existingMatch || customCat;
    }

    var statusVal = $('eqStatus').value === 'Unavailable' ? 'Unavailable' : 'Available';
    var remarkVal = $('eqRemark').value.trim();

    var btn = $('saveEquipBtn');
    btn.disabled = true;
    btn.textContent = 'Saving...';

    var rec = {
      globalNo: $('eqGlobalNo').value.trim(),
      category: categoryVal,
      model: $('eqModel').value.trim(),
      qtyId: $('eqQtyId').value.trim(),
      currentLocation: $('eqLocation').value.trim() || 'MSE',
      calibrationDate: $('eqCalDate').value.trim(),
      dueDate: $('eqDueDate').value.trim(),
      verificationCheck: $('eqVerification').value.trim(),
      maintenance: $('eqMaintenance').value.trim(),
      trackingStatus: statusVal,
      remark: remarkVal
    };

    var token = appState.session ? appState.session.token : '';
    api.saveEquipment(token, rec).then(function (res) {
      btn.disabled = false;
      btn.textContent = 'Save Equipment';
      if (!res || !res.success) {
        alert((res && res.error) || 'Failed to save equipment.');
        return;
      }
      hideModal('equipModal');
      refreshPortalData();
    }).catch(function (err) {
      btn.disabled = false;
      btn.textContent = 'Save Equipment';
      alert(err.message || 'Save failed.');
    });
  }

  /* -------------------- Track Tab -------------------- */
  function getFilteredTrackLogs() {
    var dFrom = $('trackDateFrom').value;
    var dTo = $('trackDateTo').value;
    var nameQ = ($('trackNameFilter').value || '').trim().toLowerCase();
    var equipQ = ($('trackEquipFilter').value || '').trim().toLowerCase();
    var statusF = $('trackStatusFilter').value;

    return appState.logs.filter(function (log) {
      if (statusF && log.status !== statusF) return false;
      if (nameQ) {
        var names = (log.exitName + ' ' + log.inName).toLowerCase();
        if (names.indexOf(nameQ) === -1) return false;
      }
      if (equipQ) {
        var eqTxt = [log.globalNo, log.category, log.model, log.qtyId].join(' ').toLowerCase();
        if (eqTxt.indexOf(equipQ) === -1) return false;
      }
      if (dFrom || dTo) {
        var exitDay = toYmdDate(log.exitIso || log.exitDateTime);
        var inDay = toYmdDate(log.inIso || log.inDateTime);
        var matchesExit = exitDay && (!dFrom || exitDay >= dFrom) && (!dTo || exitDay <= dTo);
        var matchesIn = inDay && (!dFrom || inDay >= dFrom) && (!dTo || inDay <= dTo);
        if (!matchesExit && !matchesIn) return false;
      }
      return true;
    });
  }

  function renderPhotoCellBtn(photoUrl, modalTitle, btnText) {
    if (!photoUrl) return '<span style="color:var(--text-muted);font-size:12px;">-</span>';
    return '<button class="btn btn-outline btn-sm view-photo-btn" data-photo="' + escHtml(photoUrl) +
      '" data-title="' + escHtml(modalTitle) + '" type="button">' + escHtml(btnText || 'View Photo') + '</button>';
  }

  function renderTrackTable() {
    var filtered = getFilteredTrackLogs();
    $('trackCountInfo').textContent = 'Showing ' + filtered.length + ' of ' + appState.logs.length + ' movement entries';

    var tbody = $('trackTableBody');
    if (filtered.length === 0) {
      tbody.innerHTML = '<tr><td colspan="14" style="text-align:center;padding:28px;color:var(--text-muted);">No Exit / In tracking logs match your filters yet. Scan an equipment QR code (or use Quick Scan) to log movements.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered.map(function (log) {
      var exitWorkerBtn = renderPhotoCellBtn(
        log.exitWorkerPhotoUrl,
        'Exit Worker Image — ' + (log.exitName || '-') + ' (' + (log.qtyId || '-') + ')',
        'View Worker'
      );
      var exitEquipBtn = renderPhotoCellBtn(
        log.exitPhotoUrl,
        'Exit Equipment Image — ' + (log.qtyId || '-'),
        'View Equip'
      );
      var inWorkerBtn = renderPhotoCellBtn(
        log.inWorkerPhotoUrl,
        'In Worker Image — ' + (log.inName || '-') + ' (' + (log.qtyId || '-') + ')',
        'View Worker'
      );
      var inEquipBtn = renderPhotoCellBtn(
        log.inPhotoUrl,
        'In Equipment Image — ' + (log.qtyId || '-'),
        'View Equip'
      );

      return '<tr>' +
        '<td class="mono">' + escHtml(log.trackId) + '</td>' +
        '<td><strong>' + escHtml(log.model) + '</strong><div style="font-size:11.5px;color:var(--text-muted);">' + escHtml(log.category) + ' (#' + escHtml(log.globalNo) + ')</div></td>' +
        '<td class="mono">' + escHtml(log.qtyId) + '</td>' +
        '<td>' + escHtml(log.exitName) + '</td>' +
        '<td>' + escHtml(log.exitDateTime) + '</td>' +
        '<td>' + escHtml(log.exitRemarks || '-') + '</td>' +
        '<td>' + exitWorkerBtn + '</td>' +
        '<td>' + exitEquipBtn + '</td>' +
        '<td>' + escHtml(log.inName || '-') + '</td>' +
        '<td>' + escHtml(log.inDateTime || '-') + '</td>' +
        '<td>' + escHtml(log.inRemarks || '-') + '</td>' +
        '<td>' + inWorkerBtn + '</td>' +
        '<td>' + inEquipBtn + '</td>' +
        '<td>' + renderStatusBadge(log.status) + '</td>' +
      '</tr>';
    }).join('');

    tbody.querySelectorAll('.view-photo-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        openPhotoViewer(btn.getAttribute('data-photo'), btn.getAttribute('data-title'));
      });
    });
  }

  function exportFilteredTracksCsv() {
    var rows = getFilteredTrackLogs();
    var headers = ['Track ID', 'Global #', 'Equipment Category', 'Machine / Equipment / Model', 'Qty / ID No.', 'Exit Name', 'Exit Date & Time', 'Exit Remarks', 'Exit Worker Image', 'Exit Equipment Image', 'In Name', 'In Date & Time', 'In Remarks', 'In Worker Image', 'In Equipment Image', 'Status'];
    var csvLines = [headers.join(',')];
    rows.forEach(function (r) {
      var vals = [r.trackId, r.globalNo, r.category, r.model, r.qtyId, r.exitName, r.exitDateTime, r.exitRemarks, r.exitWorkerPhotoUrl, r.exitPhotoUrl, r.inName, r.inDateTime, r.inRemarks, r.inWorkerPhotoUrl, r.inPhotoUrl, r.status];
      csvLines.push(vals.map(function (v) { return '"' + String(v || '').replace(/"/g, '""') + '"'; }).join(','));
    });
    var blob = new Blob([csvLines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'Masterscan_Equipment_Tracking_Log.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  function openPhotoViewer(photoUrlOrData, title) {
    $('photoModalTitle').textContent = title || 'Equipment Movement Photo';
    var content = $('photoModalContent');
    if (String(photoUrlOrData).indexOf('data:image/') === 0) {
      content.innerHTML = '<img src="' + photoUrlOrData + '" style="max-width:100%;max-height:70vh;border-radius:8px;border:1px solid var(--border);">';
      showModal('photoModal');
      return;
    }

    var idMatch = String(photoUrlOrData || '').match(/[-\w]{25,}/);
    var fileId = idMatch ? idMatch[0] : '';
    var thumbUrl = fileId ? ('https://drive.google.com/thumbnail?id=' + fileId + '&sz=w1200') : photoUrlOrData;
    content.innerHTML =
      '<div id="photoPreviewHolder"><img src="' + escHtml(thumbUrl) + '" style="max-width:100%;max-height:66vh;border-radius:8px;border:1px solid var(--border);" alt="' + escHtml(title || 'Movement Photo') + '"></div>' +
      '<div style="margin-top:12px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">' +
      '<a class="btn btn-primary btn-sm" href="' + escHtml(photoUrlOrData) + '" target="_blank" rel="noopener">Open Original in Google Drive</a>' +
      '</div>';

    var imgEl = content.querySelector('img');
    imgEl.onerror = function () {
      if (isNativeGas() || appState.mode === 'gas-api') {
        api.getDriveImageDataUrl(photoUrlOrData).then(function (res) {
          if (res && res.success && res.dataUrl) {
            imgEl.src = res.dataUrl;
          }
        });
      }
    };
    showModal('photoModal');
  }

  /* -------------------- Action Tab -------------------- */
  function renderActionTab() {
    var s = appState.actionSummary || {};
    $('kpiAvailableVal').textContent = s.available != null ? s.available : 0;
    $('kpiExitVal').textContent = s.exited != null ? s.exited : 0;
    $('kpiInVal').textContent = s.inReturned != null ? s.inReturned : 0;
    $('kpiCalVal').textContent = s.sentForCalibration != null ? s.sentForCalibration : 0;
    $('kpiTotalVal').textContent = s.total != null ? s.total : appState.equipment.length;
    renderActionDetailTable();
  }

  function renderActionDetailTable() {
    var view = appState.currentActionView || 'available';
    var q = ($('actionSearchInput').value || '').trim().toLowerCase();
    var thead = $('actionTableHead');
    var tbody = $('actionTableBody');

    if (view === 'available') {
      $('actionDetailTitle').textContent = 'Equipment Available (' + appState.actionSummary.available + ')';
      $('actionDetailSubtitle').textContent = 'Equipment currently in-house and ready for field check-out.';
      var avail = appState.equipment.filter(function (eq) {
        if (eq.trackingStatus !== 'Available') return false;
        return !q || [eq.globalNo, eq.category, eq.model, eq.qtyId].join(' ').toLowerCase().indexOf(q) !== -1;
      });
      thead.innerHTML = '<tr><th>Global #</th><th>Equipment Category</th><th>Machine / Equipment / Model</th><th>Qty / ID No.</th><th>Due Date</th><th>Location</th><th>Action</th></tr>';
      tbody.innerHTML = avail.length ? avail.map(function (eq) {
        return '<tr>' +
          '<td style="text-align:center;font-weight:700;">' + escHtml(eq.globalNo) + '</td>' +
          '<td>' + escHtml(eq.category) + '</td>' +
          '<td><strong>' + escHtml(eq.model) + '</strong></td>' +
          '<td class="mono">' + escHtml(eq.qtyId) + '</td>' +
          '<td>' + escHtml(eq.dueDate) + '</td>' +
          '<td>' + escHtml(eq.currentLocation) + '</td>' +
          '<td><button class="btn btn-warning btn-sm action-scan-btn" data-g="' + escHtml(eq.globalNo) + '" data-id="' + escHtml(eq.qtyId) + '" type="button">Log EXIT</button></td>' +
        '</tr>';
      }).join('') : '<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--text-muted);">No available items match filter.</td></tr>';
    } else if (view === 'exit') {
      $('actionDetailTitle').textContent = 'Equipment Currently Exited / Out (' + appState.actionSummary.exited + ')';
      $('actionDetailSubtitle').textContent = 'Equipment currently checked out with technicians (awaiting IN scan).';
      var exitedLogs = appState.logs.filter(function (l) {
        if (l.status !== 'Exited') return false;
        return !q || [l.globalNo, l.model, l.qtyId, l.exitName, l.exitRemarks].join(' ').toLowerCase().indexOf(q) !== -1;
      });
      thead.innerHTML = '<tr><th>Track ID</th><th>Machine / Equipment / Model</th><th>Qty / ID No.</th><th>Technician (Exit Name)</th><th>Exit Date &amp; Time</th><th>Exit Remarks</th><th>Photos</th><th>Action</th></tr>';
      tbody.innerHTML = exitedLogs.length ? exitedLogs.map(function (l) {
        var exitBtns = [];
        if (l.exitWorkerPhotoUrl) exitBtns.push(renderPhotoCellBtn(l.exitWorkerPhotoUrl, 'Exit Worker Image — ' + l.exitName + ' (' + l.qtyId + ')', 'Worker'));
        if (l.exitPhotoUrl) exitBtns.push(renderPhotoCellBtn(l.exitPhotoUrl, 'Exit Equipment Image — ' + l.qtyId, 'Equip'));
        return '<tr>' +
          '<td class="mono">' + escHtml(l.trackId) + '</td>' +
          '<td><strong>' + escHtml(l.model) + '</strong><div style="font-size:11.5px;color:var(--text-muted);">Global #' + escHtml(l.globalNo) + '</div></td>' +
          '<td class="mono">' + escHtml(l.qtyId) + '</td>' +
          '<td><strong>' + escHtml(l.exitName) + '</strong></td>' +
          '<td>' + escHtml(l.exitDateTime) + '</td>' +
          '<td>' + escHtml(l.exitRemarks || '-') + '</td>' +
          '<td style="display:flex;gap:6px;flex-wrap:wrap;">' + (exitBtns.length ? exitBtns.join('') : '-') + '</td>' +
          '<td><button class="btn btn-success btn-sm action-scan-btn" data-g="' + escHtml(l.globalNo) + '" data-id="' + escHtml(l.qtyId) + '" type="button">Log IN</button></td>' +
        '</tr>';
      }).join('') : '<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--text-muted);">No equipment is currently exited.</td></tr>';
    } else if (view === 'in') {
      $('actionDetailTitle').textContent = 'Equipment In / Returned (' + appState.actionSummary.inReturned + ')';
      $('actionDetailSubtitle').textContent = 'Completed return cycles with both Exit and In timestamps.';
      var inLogs = appState.logs.filter(function (l) {
        if (l.status !== 'In (Returned)') return false;
        return !q || [l.globalNo, l.model, l.qtyId, l.exitName, l.inName].join(' ').toLowerCase().indexOf(q) !== -1;
      });
      thead.innerHTML = '<tr><th>Track ID</th><th>Machine / Equipment / Model</th><th>Qty / ID No.</th><th>Exit Name / Time</th><th>In Name / Time</th><th>Remarks</th><th>Photos</th></tr>';
      tbody.innerHTML = inLogs.length ? inLogs.map(function (l) {
        var btns = [];
        if (l.exitWorkerPhotoUrl) btns.push(renderPhotoCellBtn(l.exitWorkerPhotoUrl, 'Exit Worker Image — ' + l.exitName + ' (' + l.qtyId + ')', 'Exit Worker'));
        if (l.exitPhotoUrl) btns.push(renderPhotoCellBtn(l.exitPhotoUrl, 'Exit Equipment Image — ' + l.qtyId, 'Exit Equip'));
        if (l.inWorkerPhotoUrl) btns.push(renderPhotoCellBtn(l.inWorkerPhotoUrl, 'In Worker Image — ' + l.inName + ' (' + l.qtyId + ')', 'In Worker'));
        if (l.inPhotoUrl) btns.push(renderPhotoCellBtn(l.inPhotoUrl, 'In Equipment Image — ' + l.qtyId, 'In Equip'));
        return '<tr>' +
          '<td class="mono">' + escHtml(l.trackId) + '</td>' +
          '<td><strong>' + escHtml(l.model) + '</strong></td>' +
          '<td class="mono">' + escHtml(l.qtyId) + '</td>' +
          '<td><strong>' + escHtml(l.exitName) + '</strong><div style="font-size:11.5px;color:var(--text-muted);">' + escHtml(l.exitDateTime) + '</div></td>' +
          '<td><strong>' + escHtml(l.inName) + '</strong><div style="font-size:11.5px;color:var(--text-muted);">' + escHtml(l.inDateTime) + '</div></td>' +
          '<td><div>Out: ' + escHtml(l.exitRemarks || '-') + '</div><div>In: ' + escHtml(l.inRemarks || '-') + '</div></td>' +
          '<td style="display:flex;gap:6px;flex-wrap:wrap;">' + (btns.length ? btns.join('') : '-') + '</td>' +
        '</tr>';
      }).join('') : '<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--text-muted);">No equipment returns logged yet.</td></tr>';
    } else {
      $('actionDetailTitle').textContent = 'Sent for Calibration (' + appState.actionSummary.sentForCalibration + ')';
      $('actionDetailSubtitle').textContent = 'Items flagged as "Sent for Calibration" in the Master Equipment List.';
      var calItems = appState.equipment.filter(function (eq) {
        if (String(eq.remark || '').toLowerCase().indexOf('sent for calibration') === -1) return false;
        return !q || [eq.globalNo, eq.category, eq.model, eq.qtyId].join(' ').toLowerCase().indexOf(q) !== -1;
      });
      thead.innerHTML = '<tr><th>Global #</th><th>Equipment Category</th><th>Machine / Equipment / Model</th><th>Qty / ID No.</th><th>Calibration Date</th><th>Due Date</th><th>Remark</th></tr>';
      tbody.innerHTML = calItems.map(function (eq) {
        return '<tr>' +
          '<td style="text-align:center;font-weight:700;">' + escHtml(eq.globalNo) + '</td>' +
          '<td>' + escHtml(eq.category) + '</td>' +
          '<td><strong>' + escHtml(eq.model) + '</strong></td>' +
          '<td class="mono">' + escHtml(eq.qtyId) + '</td>' +
          '<td>' + escHtml(eq.calibrationDate) + '</td>' +
          '<td>' + escHtml(eq.dueDate) + '</td>' +
          '<td><span class="badge badge-cal">' + escHtml(eq.remark) + '</span></td>' +
        '</tr>';
      }).join('');
    }

    tbody.querySelectorAll('.action-scan-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        openScanScreen(btn.getAttribute('data-g'), btn.getAttribute('data-id'));
      });
    });
    tbody.querySelectorAll('.view-photo-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        openPhotoViewer(btn.getAttribute('data-photo'), btn.getAttribute('data-title'));
      });
    });
  }

  /* -------------------- Summary & Calibration Tab -------------------- */
  function openRemoveCategoryModal(catName) {
    var cleanCat = String(catName || '').trim();
    if (!cleanCat) return;
    var catNorm = cleanCat.toLowerCase();
    var itemCount = appState.equipment.filter(function (eq) {
      return String(eq.category || '').trim().toLowerCase() === catNorm;
    }).length;
    var otherCats = getDisplayCategories().filter(function (c) {
      return c.toLowerCase() !== catNorm;
    });

    $('rmCatName').value = cleanCat;
    $('rmCatSummary').textContent = 'Remove "' + cleanCat + '" from the Equipment Category list' +
      (itemCount > 0 ? (' (' + itemCount + ' equipment item' + (itemCount === 1 ? '' : 's') + ' currently assigned).') : ' (0 equipment items assigned).');
    $('rmCatAlert').className = 'alert hidden';
    $('rmCatTarget').innerHTML = otherCats.map(function (c) {
      return '<option value="' + escHtml(c) + '">' + escHtml(c) + '</option>';
    }).join('');

    if (itemCount > 0) {
      $('rmCatItemsSection').classList.remove('hidden');
      if (otherCats.length > 0) {
        $('rmCatActReassign').disabled = false;
        $('rmCatActReassign').checked = true;
      } else {
        $('rmCatActReassign').disabled = true;
        $('rmCatActDelete').checked = true;
      }
      updateRemoveCategoryChoiceUi();
    } else {
      $('rmCatItemsSection').classList.add('hidden');
    }
    showModal('removeCatModal');
  }

  function updateRemoveCategoryChoiceUi() {
    var isReassign = $('rmCatActReassign').checked;
    $('rmCatTarget').disabled = !isReassign;
    $('rmCatTargetWrap').classList.toggle('hidden', !isReassign);
  }

  function handleRemoveCategorySubmit(e) {
    e.preventDefault();
    var catName = $('rmCatName').value.trim();
    if (!catName) return;
    var hasItems = !$('rmCatItemsSection').classList.contains('hidden');
    var actionOnItems = 'delete';
    var targetCat = '';
    if (hasItems) {
      actionOnItems = $('rmCatActDelete').checked ? 'delete' : 'reassign';
      if (actionOnItems === 'reassign') {
        targetCat = $('rmCatTarget').value.trim();
        if (!targetCat) {
          showAuthModalAlert('rmCatAlert', false, 'Please select a target category for the equipment items.');
          return;
        }
      }
    }

    var btn = $('confirmRemoveCatBtn');
    btn.disabled = true;
    btn.textContent = 'Removing...';
    $('rmCatAlert').className = 'alert hidden';

    var token = appState.session ? appState.session.token : '';
    api.removeCategory(token, {
      categoryName: catName,
      actionOnItems: actionOnItems,
      targetCategory: targetCat
    }).then(function (res) {
      btn.disabled = false;
      btn.textContent = 'Confirm Remove';
      if (!res || !res.success) {
        showAuthModalAlert('rmCatAlert', false, (res && res.error) || 'Failed to remove category.');
        return;
      }
      if ($('masterCatFilter').value.toLowerCase() === catName.toLowerCase()) {
        $('masterCatFilter').value = '';
      }
      if ($('allQrCatFilter').value.toLowerCase() === catName.toLowerCase()) {
        $('allQrCatFilter').value = '';
      }
      hideModal('removeCatModal');
      refreshPortalData();
    }).catch(function (err) {
      btn.disabled = false;
      btn.textContent = 'Confirm Remove';
      showAuthModalAlert('rmCatAlert', false, err.message || 'Failed to remove category.');
    });
  }

  function renderSummaryAndCalibration() {
    var catMap = {};
    var order = [];
    getDisplayCategories().forEach(function (c) {
      catMap[c] = { category: c, total: 0, cal: 0, active: 0, flagged: 0 };
      order.push(c);
    });
    appState.equipment.forEach(function (eq) {
      if (!catMap[eq.category]) {
        catMap[eq.category] = { category: eq.category, total: 0, cal: 0, active: 0, flagged: 0 };
        order.push(eq.category);
      }
      var bucket = catMap[eq.category];
      bucket.total++;
      var remLow = String(eq.remark || '').toLowerCase();
      var isCal = remLow.indexOf('sent for calibration') !== -1;
      var isNotInUse = remLow.indexOf('not in use') !== -1;
      if (isCal) bucket.cal++;
      if (isNotInUse) bucket.flagged++;
      if (!isCal && !isNotInUse) bucket.active++;
    });

    var maxCatTotal = order.reduce(function (m, c) { return Math.max(m, catMap[c].total); }, 1);
    var totAll = 0, totCal = 0, totAct = 0, totFlag = 0;

    var rowsHtml = order.map(function (c) {
      var b = catMap[c];
      totAll += b.total; totCal += b.cal; totAct += b.active; totFlag += b.flagged;
      var pct = Math.round((b.total / maxCatTotal) * 100);
      return '<tr>' +
        '<td>' +
          '<div class="cat-cell-wrap">' +
            '<button type="button" class="cat-remove-btn" data-remove-cat="' + escHtml(b.category) + '" title="Remove Equipment Category" aria-label="Remove category ' + escHtml(b.category) + '">&times;</button>' +
            '<strong>' + escHtml(b.category) + '</strong>' +
          '</div>' +
        '</td>' +
        '<td style="text-align:center;font-weight:700;">' + b.total + '</td>' +
        '<td style="text-align:center;">' + b.cal + '</td>' +
        '<td style="text-align:center;">' + b.active + '</td>' +
        '<td style="text-align:center;">' + b.flagged + '</td>' +
        '<td><div class="summary-bar-track"><div class="summary-bar-fill" style="width:' + pct + '%;"></div></div></td>' +
      '</tr>';
    }).join('');

    rowsHtml += '<tr style="background:#E8EEF5;font-weight:800;">' +
      '<td>TOTAL</td>' +
      '<td style="text-align:center;">' + totAll + '</td>' +
      '<td style="text-align:center;">' + totCal + '</td>' +
      '<td style="text-align:center;">' + totAct + '</td>' +
      '<td style="text-align:center;">' + totFlag + '</td>' +
      '<td>100%</td>' +
    '</tr>';
    $('summaryTableBody').innerHTML = rowsHtml;

    $('summaryTableBody').querySelectorAll('.cat-remove-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        openRemoveCategoryModal(btn.getAttribute('data-remove-cat'));
      });
    });

    var calItems = appState.equipment.filter(function (eq) {
      return String(eq.remark || '').toLowerCase().indexOf('sent for calibration') !== -1;
    });
    $('calTableBody').innerHTML = calItems.map(function (eq, idx) {
      return '<tr>' +
        '<td style="text-align:center;font-weight:700;">' + (idx + 1) + '</td>' +
        '<td>' + escHtml(eq.category) + '</td>' +
        '<td><strong>' + escHtml(eq.model) + '</strong></td>' +
        '<td class="mono">' + escHtml(eq.qtyId) + '</td>' +
        '<td>' + escHtml(eq.calibrationDate) + '</td>' +
        '<td>' + escHtml(eq.dueDate) + '</td>' +
        '<td>' + escHtml(eq.verificationCheck) + '</td>' +
        '<td>' + escHtml(eq.currentLocation) + '</td>' +
        '<td><span class="badge badge-cal">' + escHtml(eq.remark) + '</span></td>' +
      '</tr>';
    }).join('');
  }

  /* -------------------- Quick Scan Modal -------------------- */
  function handleQuickScanLookup() {
    var q = ($('quickScanInput').value || '').trim().toLowerCase();
    var container = $('quickScanMatches');
    if (!q) {
      container.innerHTML = '<div class="alert alert-warn">Please type a Qty / ID No. or Global #.</div>';
      return;
    }
    var matches = appState.equipment.filter(function (eq) {
      return String(eq.globalNo) === q || String(eq.qtyId).toLowerCase().indexOf(q) !== -1 || String(eq.model).toLowerCase().indexOf(q) !== -1;
    }).slice(0, 12);

    if (matches.length === 0) {
      container.innerHTML = '<div class="alert alert-error">No equipment matched "' + escHtml(q) + '".</div>';
      return;
    }

    if (matches.length === 1) {
      hideModal('quickScanModal');
      openScanScreen(matches[0].globalNo, matches[0].qtyId);
      return;
    }

    container.innerHTML = matches.map(function (eq) {
      return '<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px;border:1px solid var(--border);border-radius:8px;margin-bottom:8px;">' +
        '<div><div><strong>' + escHtml(eq.model) + '</strong></div>' +
        '<div style="font-size:12px;color:var(--text-muted);">' + escHtml(eq.category) + ' &bull; ID: <span class="mono">' + escHtml(eq.qtyId) + '</span> &bull; Global #' + escHtml(eq.globalNo) + '</div></div>' +
        '<button class="btn btn-primary btn-sm pick-scan-btn" data-g="' + escHtml(eq.globalNo) + '" data-id="' + escHtml(eq.qtyId) + '" type="button">Scan</button>' +
      '</div>';
    }).join('');

    container.querySelectorAll('.pick-scan-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        hideModal('quickScanModal');
        openScanScreen(b.getAttribute('data-g'), b.getAttribute('data-id'));
      });
    });
  }

  function getCameraElIds(target) {
    if (target === 'login') {
      return {
        openBtn: 'scanLoginOpenCamBtn',
        camWrap: 'scanLoginCamWrap',
        video: 'scanLoginVideo',
        snapBtn: 'scanLoginSnapBtn',
        flipBtn: 'scanLoginFlipCamBtn',
        cancelBtn: 'scanLoginCancelCamBtn',
        camErr: 'scanLoginCamError',
        previewWrap: 'scanLoginPhotoWrap',
        previewImg: 'scanLoginPhotoImg',
        clearBtn: 'clearScanLoginPhotoBtn'
      };
    }
    return {
      openBtn: 'scanOpenCamBtn',
      camWrap: 'scanCamWrap',
      video: 'scanVideo',
      snapBtn: 'scanSnapBtn',
      flipBtn: 'scanFlipCamBtn',
      cancelBtn: 'scanCancelCamBtn',
      camErr: 'scanCamError',
      previewWrap: 'scanPhotoPreviewWrap',
      previewImg: 'scanPhotoPreviewImg',
      clearBtn: 'clearScanPhotoBtn'
    };
  }

  function stopScanCameraStream() {
    if (appState.scanContext && appState.scanContext.cameraStream) {
      try {
        appState.scanContext.cameraStream.getTracks().forEach(function (track) { track.stop(); });
      } catch (e) {}
      appState.scanContext.cameraStream = null;
    }
    ['scanLoginCamWrap', 'scanCamWrap'].forEach(function (wrapId) {
      var el = $(wrapId);
      if (el) el.classList.add('hidden');
    });
  }

  function startLiveCameraSession(target) {
    stopScanCameraStream();
    var ids = getCameraElIds(target);
    var errEl = $(ids.camErr);
    if (errEl) errEl.classList.add('hidden');
    if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      if (errEl) {
        errEl.textContent = 'Live camera access is unavailable in this browser. Open this HTTPS link on a phone or laptop with a camera.';
        errEl.classList.remove('hidden');
      }
      return;
    }

    var facingKey = (target === 'login') ? 'cameraFacingLogin' : 'cameraFacingPortal';
    var defaultFacing = (target === 'login') ? 'user' : 'environment';
    var facing = (appState.scanContext && appState.scanContext[facingKey]) || defaultFacing;
    navigator.mediaDevices.getUserMedia({
      video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    }).catch(function () {
      return navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    }).then(function (stream) {
      appState.scanContext.cameraStream = stream;
      var vid = $(ids.video);
      if (!vid) { stopScanCameraStream(); return; }
      vid.srcObject = stream;
      if (typeof vid.play === 'function') vid.play();
      var box = $(ids.camWrap);
      if (box) box.classList.remove('hidden');
    }).catch(function (err) {
      if (errEl) {
        errEl.textContent = 'Unable to start camera: ' + ((err && err.message) || String(err));
        errEl.classList.remove('hidden');
      }
    });
  }

  function snapLiveCameraPhoto(target) {
    var ids = getCameraElIds(target);
    var vid = $(ids.video);
    if (!vid) return;
    var w = vid.videoWidth || 640;
    var h = vid.videoHeight || 480;
    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    var c = canvas.getContext('2d');
    c.drawImage(vid, 0, 0, w, h);
    var dataUrl = canvas.toDataURL('image/jpeg', 0.88);
    stopScanCameraStream();

    var img = new Image();
    img.onload = function () {
      if (target === 'login') {
        appState.scanContext.workerRawImage = img;
        if ($(ids.previewImg)) $(ids.previewImg).src = dataUrl;
        if ($(ids.previewWrap)) $(ids.previewWrap).classList.remove('hidden');
        if ($(ids.clearBtn)) $(ids.clearBtn).classList.remove('hidden');
      } else {
        appState.scanContext.rawImage = img;
        restampPhotoIfPresent();
      }
    };
    img.src = dataUrl;
  }

  function bindLiveCameraControls(target) {
    var ids = getCameraElIds(target);
    $(ids.openBtn).addEventListener('click', function () {
      startLiveCameraSession(target);
    });
    $(ids.snapBtn).addEventListener('click', function () {
      snapLiveCameraPhoto(target);
    });
    $(ids.flipBtn).addEventListener('click', function () {
      var facingKey = (target === 'login') ? 'cameraFacingLogin' : 'cameraFacingPortal';
      var cur = appState.scanContext[facingKey] || (target === 'login' ? 'user' : 'environment');
      appState.scanContext[facingKey] = (cur === 'user') ? 'environment' : 'user';
      startLiveCameraSession(target);
    });
    $(ids.cancelBtn).addEventListener('click', stopScanCameraStream);
    $(ids.clearBtn).addEventListener('click', function () {
      if (target === 'login') {
        appState.scanContext.workerRawImage = null;
      } else {
        appState.scanContext.rawImage = null;
        appState.scanContext.stampedDataUrl = '';
      }
      if ($(ids.previewWrap)) $(ids.previewWrap).classList.add('hidden');
      if ($(ids.clearBtn)) $(ids.clearBtn).classList.add('hidden');
    });
  }

  function getNamesForDepartment(deptVal) {
    var map = (appState.scanContext && appState.scanContext.namesByDept) || {};
    var clean = String(deptVal || '').trim();
    if (!clean) return [];
    if (Array.isArray(map[clean])) return map[clean];
    var keys = Object.keys(map);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === clean.toLowerCase()) return map[keys[i]] || [];
    }
    return [];
  }

  function populateTechnicianNamesDropdown(deptVal) {
    var sel = $('scanLoginIdentifier');
    if (!sel) return;
    var cleanDept = String(deptVal || '').trim();
    if (!cleanDept) {
      sel.disabled = true;
      sel.innerHTML = '<option value="">-- Select Department first --</option>';
      return;
    }
    var names = getNamesForDepartment(cleanDept);
    if (!names.length) {
      sel.disabled = true;
      sel.innerHTML = '<option value="">-- No names found in ' + escHtml(cleanDept) + ' --</option>';
      return;
    }
    sel.disabled = false;
    sel.innerHTML = (names.length !== 1 ? '<option value="">-- Select Name --</option>' : '') +
      names.map(function (n) {
        return '<option value="' + escHtml(n) + '">' + escHtml(n) + '</option>';
      }).join('');
  }

  /* -------------------- Mobile QR Scan Screen (Technician Login -> Status Portal) -------------------- */
  function openScanScreen(globalNo, qtyId) {
    stopScanCameraStream();
    if (appState.scanContext.timerId) {
      clearInterval(appState.scanContext.timerId);
      appState.scanContext.timerId = null;
    }
    appState.scanContext = {
      globalNo: String(globalNo || '').trim(),
      qtyId: String(qtyId || '').trim(),
      departments: [],
      namesByDept: {},
      techToken: '',
      technician: null,
      equipment: null,
      openExit: null,
      mode: 'EXIT',
      capturedTimestampDisplay: '',
      capturedIso: '',
      rawImage: null,
      workerRawImage: null,
      stampedDataUrl: '',
      cameraStream: null,
      cameraFacingLogin: 'user',
      cameraFacingPortal: 'environment',
      timerId: null
    };

    $('loginView').classList.add('hidden');
    $('portalView').classList.add('hidden');
    $('scanView').classList.remove('hidden');

    var body = $('scanBody');
    body.innerHTML = '<div class="alert alert-info">Loading technician login portal for Global #' + escHtml(globalNo || '-') + '...</div>';

    api.scanInit(globalNo, qtyId).then(function (meta) {
      if (!meta || !meta.success) {
        body.innerHTML = '<div class="alert alert-error">' + escHtml((meta && meta.error) || 'Could not load scan login portal.') + '</div>';
        return;
      }
      appState.scanContext.departments = meta.departments || [];
      appState.scanContext.namesByDept = meta.namesByDept || {};
      renderScanLoginForm(meta);
    }).catch(function (err) {
      body.innerHTML = '<div class="alert alert-error">' + escHtml(err.message || 'Could not load technician login.') + '</div>';
    });
  }

  function renderScanLoginForm(meta) {
    stopScanCameraStream();
    if (appState.scanContext.timerId) {
      clearInterval(appState.scanContext.timerId);
      appState.scanContext.timerId = null;
    }
    var gNo = (meta && meta.globalNo) || appState.scanContext.globalNo;
    var qId = (meta && meta.qtyId) || appState.scanContext.qtyId;
    var depts = (meta && meta.departments) || appState.scanContext.departments || [];
    if (meta && meta.namesByDept) {
      appState.scanContext.namesByDept = meta.namesByDept;
    }
    var deptOptions = (depts.length !== 1
      ? '<option value="">-- Select Department --</option>'
      : '') +
      depts.map(function (d) {
        return '<option value="' + escHtml(d) + '">' + escHtml(d) + '</option>';
      }).join('');

    $('scanBody').innerHTML =
      '<div class="alert alert-info"><strong>Equipment QR Scanned: Global #' + escHtml(gNo || '-') + '</strong>' +
        (qId ? (' (' + escHtml(qId) + ')') : '') + '<br>Sign in to open the equipment status portal.</div>' +
      '<h3 class="scan-login-title">Technician Login Portal</h3>' +
      '<p class="scan-login-sub">Select Department, pick your Name, enter Password, and capture a Live Worker Image.</p>' +
      '<div id="scanLoginError" class="alert alert-error hidden"></div>' +
      '<form id="scanLoginForm">' +
        '<div class="scan-form-group">' +
          '<label class="field-label" for="scanLoginDept">Department</label>' +
          '<select id="scanLoginDept" class="select" required>' + deptOptions + '</select>' +
        '</div>' +
        '<div class="scan-form-group">' +
          '<label class="field-label" for="scanLoginIdentifier">Name</label>' +
          '<select id="scanLoginIdentifier" class="select" required><option value="">-- Select Department first --</option></select>' +
        '</div>' +
        '<div class="scan-form-group">' +
          '<label class="field-label" for="scanLoginPassword">Password</label>' +
          '<div class="pwd-wrap">' +
            '<input id="scanLoginPassword" class="input" type="password" placeholder="Enter Password" autocomplete="current-password" required>' +
            '<button id="scanLoginPwdToggle" class="pwd-eye-btn" type="button" aria-label="Show or hide password">' +
              '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
                '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>' +
                '<circle cx="12" cy="12" r="3"></circle>' +
              '</svg>' +
            '</button>' +
          '</div>' +
        '</div>' +
        '<div class="scan-form-group">' +
          '<label class="field-label">Capture Worker Live Image (Camera)</label>' +
          '<div class="scan-photo-actions">' +
            '<button id="scanLoginOpenCamBtn" class="btn btn-outline btn-sm" type="button">Open Camera (Live Capture)</button>' +
            '<button id="clearScanLoginPhotoBtn" class="btn btn-outline btn-sm hidden" type="button">Remove Photo</button>' +
          '</div>' +
          '<div id="scanLoginCamError" class="alert alert-error mt-2 hidden"></div>' +
          '<div id="scanLoginCamWrap" class="camera-live-box hidden">' +
            '<video id="scanLoginVideo" class="camera-live-video" autoplay playsinline muted></video>' +
            '<div class="camera-live-controls">' +
              '<button id="scanLoginSnapBtn" class="btn btn-success btn-sm" type="button">Capture Live Photo</button>' +
              '<button id="scanLoginFlipCamBtn" class="btn btn-outline btn-sm" type="button">Switch Camera</button>' +
              '<button id="scanLoginCancelCamBtn" class="btn btn-outline btn-sm" type="button">Cancel</button>' +
            '</div>' +
          '</div>' +
          '<div id="scanLoginPhotoWrap" class="photo-preview-box hidden">' +
            '<img id="scanLoginPhotoImg" alt="Worker preview">' +
            '<div class="help-note">Live worker photo captured — will be date/time stamped &amp; saved on Confirm &amp; Save.</div>' +
          '</div>' +
        '</div>' +
        '<button id="scanLoginSubmitBtn" class="btn btn-primary btn-full-submit" type="submit">Sign In &amp; Open Status Portal</button>' +
      '</form>';

    populateTechnicianNamesDropdown($('scanLoginDept').value);
    $('scanLoginDept').addEventListener('change', function () {
      populateTechnicianNamesDropdown($('scanLoginDept').value);
    });

    if (appState.scanContext.workerRawImage && appState.scanContext.workerRawImage.src) {
      $('scanLoginPhotoImg').src = appState.scanContext.workerRawImage.src;
      $('scanLoginPhotoWrap').classList.remove('hidden');
      $('clearScanLoginPhotoBtn').classList.remove('hidden');
    }

    $('scanLoginPwdToggle').addEventListener('click', function () {
      var pwdEl = $('scanLoginPassword');
      pwdEl.type = pwdEl.type === 'password' ? 'text' : 'password';
    });

    bindLiveCameraControls('login');

    $('scanLoginForm').addEventListener('submit', function (e) {
      e.preventDefault();
      stopScanCameraStream();
      var errBox = $('scanLoginError');
      errBox.classList.add('hidden');
      var deptVal = $('scanLoginDept').value.trim();
      var idVal = $('scanLoginIdentifier').value.trim();
      var pwdVal = $('scanLoginPassword').value;
      if (!deptVal) {
        errBox.textContent = 'Please select a Department.';
        errBox.classList.remove('hidden');
        return;
      }
      if (!idVal) {
        errBox.textContent = 'Please select your Name.';
        errBox.classList.remove('hidden');
        return;
      }

      var btn = $('scanLoginSubmitBtn');
      btn.disabled = true;
      btn.textContent = 'Verifying...';

      api.technicianLogin({
        department: deptVal,
        identifier: idVal,
        password: pwdVal,
        globalNo: gNo,
        qtyId: qId
      }).then(function (res) {
        btn.disabled = false;
        btn.textContent = 'Sign In & Open Status Portal';
        if (!res || !res.success) {
          errBox.textContent = (res && res.error) || 'Invalid credentials.';
          errBox.classList.remove('hidden');
          return;
        }
        appState.scanContext.techToken = res.techToken || '';
        appState.scanContext.technician = res.technician || { username: idVal, department: deptVal };
        if (res.scanState && res.scanState.success) {
          renderScanStateOrAmbiguous(res.scanState);
        } else {
          errBox.textContent = (res.scanState && res.scanState.error) || 'Could not load equipment status.';
          errBox.classList.remove('hidden');
        }
      }).catch(function (err) {
        btn.disabled = false;
        btn.textContent = 'Sign In & Open Status Portal';
        errBox.textContent = err.message || 'Technician login failed.';
        errBox.classList.remove('hidden');
      });
    });
  }

  function renderScanStateOrAmbiguous(res) {
    var body = $('scanBody');
    if (!res || !res.success) {
      body.innerHTML = '<div class="alert alert-error">' + escHtml((res && res.error) || 'Could not load equipment details.') + '</div>';
      return;
    }
    if (res.ambiguous && res.matches) {
      var qId = appState.scanContext.qtyId || '';
      body.innerHTML =
        '<div class="alert alert-warn">Multiple equipment records share ID <strong>' + escHtml(qId) + '</strong>. Please select the exact equipment:</div>' +
        res.matches.map(function (m) {
          return '<div style="padding:12px;border:1px solid var(--border);border-radius:8px;margin-bottom:10px;display:flex;justify-content:space-between;align-items:center;gap:10px;">' +
            '<div><strong>' + escHtml(m.model) + '</strong><div style="font-size:12px;color:var(--text-muted);">' + escHtml(m.category) + ' (Global #' + escHtml(m.globalNo) + ')</div></div>' +
            '<button class="btn btn-primary btn-sm choose-ambig-btn" data-g="' + escHtml(m.globalNo) + '" data-id="' + escHtml(m.qtyId) + '" type="button">Select</button>' +
          '</div>';
        }).join('');
      body.querySelectorAll('.choose-ambig-btn').forEach(function (b) {
        b.addEventListener('click', function () {
          api.scanInfo(b.getAttribute('data-g'), b.getAttribute('data-id')).then(renderScanStateOrAmbiguous);
        });
      });
      return;
    }
    renderScanForm(res);
  }

  function renderScanForm(scanRes) {
    stopScanCameraStream();
    if (appState.scanContext.timerId) {
      clearInterval(appState.scanContext.timerId);
      appState.scanContext.timerId = null;
    }

    var eq = scanRes.equipment;
    var openExit = scanRes.openExit;
    var mode = openExit ? 'IN' : 'EXIT';
    var now = new Date();
    var initialStamp = formatDisplayDateTime(now);
    var technician = appState.scanContext.technician || { username: '', department: '' };
    var preservedEquipImage = appState.scanContext.rawImage || null;
    var hasWorkerImage = Boolean(appState.scanContext.workerRawImage);

    appState.scanContext.equipment = eq;
    appState.scanContext.openExit = openExit;
    appState.scanContext.mode = mode;
    appState.scanContext.capturedTimestampDisplay = initialStamp;
    appState.scanContext.capturedIso = now.toISOString();
    appState.scanContext.rawImage = preservedEquipImage;
    appState.scanContext.stampedDataUrl = '';
    appState.scanContext.timerId = null;

    var isCal = String(eq.remark || '').toLowerCase().indexOf('sent for calibration') !== -1;
    var statusBanner = mode === 'EXIT'
      ? '<div class="alert alert-success"><strong>STATUS: AVAILABLE</strong> — Ready to log Equipment <strong>EXIT</strong></div>'
      : '<div class="alert alert-warn"><strong>STATUS: UNAVAILABLE (EXITED)</strong><br>Taken by <strong>' + escHtml(openExit.exitName) + '</strong> on <strong>' + escHtml(openExit.exitDateTime) + '</strong>' +
        (openExit.exitRemarks ? '<br>Exit Remarks: ' + escHtml(openExit.exitRemarks) : '') + '</div>';

    var calBanner = isCal
      ? '<div class="alert alert-error"><strong>Calibration Notice:</strong> Remark on Masterlist says "' + escHtml(eq.remark) + '".</div>'
      : '';

    var techSessionBar =
      '<div class="tech-session-bar">' +
        '<div><strong>Logged-in Worker:</strong> ' + escHtml(technician.username || '-') +
          (technician.department ? (' (' + escHtml(technician.department) + ')') : '') + '</div>' +
        '<button id="scanTechLogoutBtn" class="btn btn-outline btn-sm" type="button">Switch Worker</button>' +
      '</div>';

    $('scanBody').innerHTML =
      techSessionBar + statusBanner + calBanner +
      '<div class="detail-grid">' +
        '<div class="detail-item"><span>Global #</span><strong>#' + escHtml(eq.globalNo) + (eq.catSNo ? (' (Cat. S.No. ' + escHtml(eq.catSNo) + ')') : '') + '</strong></div>' +
        '<div class="detail-item"><span>Qty / ID No.</span><strong class="mono">' + escHtml(eq.qtyId || '-') + '</strong></div>' +
        '<div class="detail-item full"><span>Equipment Category</span><strong>' + escHtml(eq.category) + '</strong></div>' +
        '<div class="detail-item full"><span>Machine / Equipment / Model</span><strong>' + escHtml(eq.model) + '</strong></div>' +
        '<div class="detail-item"><span>Calibration Date</span><strong>' + escHtml(eq.calibrationDate || '-') + '</strong></div>' +
        '<div class="detail-item"><span>Due Date</span><strong>' + escHtml(eq.dueDate || '-') + '</strong></div>' +
        '<div class="detail-item"><span>Verification Check</span><strong>' + escHtml(eq.verificationCheck || '-') + '</strong></div>' +
        '<div class="detail-item"><span>Maintenance</span><strong>' + escHtml(eq.maintenance || '-') + '</strong></div>' +
        '<div class="detail-item"><span>Current Location</span><strong>' + escHtml(eq.currentLocation || '-') + '</strong></div>' +
        '<div class="detail-item"><span>Remark</span><strong>' + escHtml(eq.remark || 'None') + '</strong></div>' +
      '</div>' +

      '<form id="scanEntryForm" class="scan-entry-form">' +
        '<h3 class="scan-entry-heading">' + (mode === 'EXIT' ? 'Equipment EXIT Entry' : 'Equipment IN (Return) Entry') + '</h3>' +
        '<div class="scan-form-group">' +
          '<label class="field-label" for="scanTechName">Name (Equipment Entry Name):</label>' +
          '<input id="scanTechName" class="input" type="text" value="' + escHtml(technician.username || '') + '" readonly required>' +
        '</div>' +
        '<div class="scan-form-group">' +
          '<label class="field-label" for="scanTechDept">Department:</label>' +
          '<input id="scanTechDept" class="input" type="text" value="' + escHtml(technician.department || '') + '" readonly>' +
        '</div>' +

        (mode === 'IN'
          ? '<div class="scan-form-group"><label class="field-label">Exit Date &amp; Time (Recorded):</label><input class="input" type="text" value="' + escHtml(openExit.exitDateTime) + '" readonly></div>'
          : '') +

        '<div class="scan-form-group">' +
          '<label class="field-label" for="scanAutoTime">' + (mode === 'EXIT' ? 'Exit Date &amp; Time (Auto-captured on scan):' : 'In Date &amp; Time (Auto-captured on scan):') + '</label>' +
          '<input id="scanAutoTime" class="input" type="text" value="' + escHtml(initialStamp) + '" readonly>' +
        '</div>' +

        '<div class="scan-form-group">' +
          '<label class="field-label">Equipment Image (Date &amp; Time stamped on image):</label>' +
          '<div class="scan-photo-actions">' +
            '<button id="scanOpenCamBtn" class="btn btn-outline btn-sm" type="button">Open Camera (Live Capture)</button>' +
            '<button id="clearScanPhotoBtn" class="btn btn-outline btn-sm hidden" type="button">Remove Photo</button>' +
          '</div>' +
          (hasWorkerImage
            ? '<div class="help-note">Worker live photo captured at login (will also be stamped &amp; saved on Confirm &amp; Save).</div>'
            : '') +
          '<div id="scanCamError" class="alert alert-error mt-2 hidden"></div>' +
          '<div id="scanCamWrap" class="camera-live-box hidden">' +
            '<video id="scanVideo" class="camera-live-video" autoplay playsinline muted></video>' +
            '<div class="camera-live-controls">' +
              '<button id="scanSnapBtn" class="btn btn-success btn-sm" type="button">Capture Live Photo</button>' +
              '<button id="scanFlipCamBtn" class="btn btn-outline btn-sm" type="button">Switch Camera</button>' +
              '<button id="scanCancelCamBtn" class="btn btn-outline btn-sm" type="button">Cancel</button>' +
            '</div>' +
          '</div>' +
          '<div id="scanPhotoPreviewWrap" class="photo-preview-box hidden">' +
            '<img id="scanPhotoPreviewImg" alt="Timestamped equipment image preview">' +
            '<div class="help-note">Equipment image captured — Date &amp; time automatically stamped onto the saved photo.</div>' +
          '</div>' +
        '</div>' +

        '<div class="scan-form-group">' +
          '<label class="field-label" for="scanRemarks">Remarks (' + mode + '):</label>' +
          '<textarea id="scanRemarks" class="textarea" rows="2" placeholder="Enter condition, site name, or remarks..."></textarea>' +
        '</div>' +

        '<div id="scanSubmitFeedback"></div>' +
        '<button id="scanSubmitBtn" class="btn btn-full-submit ' + (mode === 'EXIT' ? 'btn-warning' : 'btn-success') + '" type="submit">' +
          (mode === 'EXIT' ? 'Confirm & Save Equipment EXIT' : 'Confirm & Save Equipment IN') +
        '</button>' +
      '</form>';

    if (appState.scanContext.rawImage) {
      restampPhotoIfPresent();
    }

    $('scanTechLogoutBtn').addEventListener('click', function () {
      stopScanCameraStream();
      appState.scanContext.techToken = '';
      appState.scanContext.technician = null;
      appState.scanContext.rawImage = null;
      appState.scanContext.workerRawImage = null;
      appState.scanContext.stampedDataUrl = '';
      renderScanLoginForm({
        globalNo: appState.scanContext.globalNo,
        qtyId: appState.scanContext.qtyId,
        departments: appState.scanContext.departments,
        namesByDept: appState.scanContext.namesByDept
      });
    });

    // Live clock update on scan form until submitted
    appState.scanContext.timerId = setInterval(function () {
      var el = $('scanAutoTime');
      if (!el) return;
      var tick = new Date();
      appState.scanContext.capturedTimestampDisplay = formatDisplayDateTime(tick);
      appState.scanContext.capturedIso = tick.toISOString();
      el.value = appState.scanContext.capturedTimestampDisplay;
    }, 1000);

    bindLiveCameraControls('portal');

    $('scanEntryForm').addEventListener('submit', handleScanFormSubmit);
  }

  /**
   * Stamps the photo canvas with Equipment ID, Action (EXIT/IN), Worker Name & Dept, and Date & Time
   * directly on the image pixels before uploading to Google Drive ("Exit and In Images").
   */
  function buildStampedPhotoDataUrl(img, labelKind) {
    var ctxState = appState.scanContext;
    if (!img || !ctxState.equipment) return '';

    var maxDim = (appState.mode === 'local') ? 960 : 1280;
    var scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    var w = Math.max(320, Math.round(img.width * scale));
    var h = Math.max(240, Math.round(img.height * scale));

    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    var c = canvas.getContext('2d');
    c.drawImage(img, 0, 0, w, h);

    var barH = Math.max(68, Math.round(h * 0.14));
    c.fillStyle = 'rgba(15, 29, 58, 0.84)';
    c.fillRect(0, h - barH, w, barH);

    var techName = (ctxState.technician && ctxState.technician.username) || ($('scanTechName') && $('scanTechName').value.trim()) || 'Worker';
    var techDept = (ctxState.technician && ctxState.technician.department) || '';
    var stamp = ctxState.capturedTimestampDisplay || formatDisplayDateTime(new Date());
    var fontSize = Math.max(12, Math.round(barH * 0.22));
    var padX = Math.max(12, Math.round(w * 0.025));
    var kindLabel = (labelKind === 'WORKER')
      ? ('WORKER (' + ctxState.mode + ') PHOTO')
      : ('EQUIPMENT ' + ctxState.mode + ' PHOTO');

    c.fillStyle = '#FFFFFF';
    c.font = '700 ' + fontSize + 'px "Segoe UI", Arial, sans-serif';
    c.fillText('MASTERSCAN ENGINEERING PTE LTD  |  ' + kindLabel, padX, h - barH + fontSize + 8);

    c.fillStyle = '#E2E8F0';
    c.font = '600 ' + Math.max(11, fontSize - 1) + 'px "Segoe UI", Arial, sans-serif';
    c.fillText('ID: ' + (ctxState.equipment.qtyId || '-') + ' (#' + ctxState.equipment.globalNo + ')  |  Worker: ' + techName + (techDept ? ' (' + techDept + ')' : ''), padX, h - barH + fontSize * 2 + 13);

    c.fillStyle = '#FCD34D';
    c.font = '700 ' + Math.max(11, fontSize - 1) + 'px Consolas, monospace';
    c.fillText('Date & Time: ' + stamp, padX, h - 10);

    var quality = (appState.mode === 'local') ? 0.76 : 0.84;
    return canvas.toDataURL('image/jpeg', quality);
  }

  function restampPhotoIfPresent() {
    var ctxState = appState.scanContext;
    if (!ctxState.rawImage || !ctxState.equipment) return;
    var stamped = buildStampedPhotoDataUrl(ctxState.rawImage, 'EQUIPMENT');
    ctxState.stampedDataUrl = stamped;
    $('scanPhotoPreviewImg').src = stamped;
    $('scanPhotoPreviewWrap').classList.remove('hidden');
    $('clearScanPhotoBtn').classList.remove('hidden');
  }

  function handleScanFormSubmit(e) {
    e.preventDefault();
    stopScanCameraStream();
    var ctxState = appState.scanContext;
    var technician = ctxState.technician || {};
    var name = (technician.username || ($('scanTechName') && $('scanTechName').value.trim()) || '').trim();
    if (!name) {
      alert('Technician login required.');
      return;
    }

    if (ctxState.timerId) {
      clearInterval(ctxState.timerId);
      ctxState.timerId = null;
    }

    // Re-stamp once at exact submit moment so image timestamp matches saved record
    var submitNow = new Date();
    ctxState.capturedTimestampDisplay = formatDisplayDateTime(submitNow);
    ctxState.capturedIso = submitNow.toISOString();
    $('scanAutoTime').value = ctxState.capturedTimestampDisplay;
    restampPhotoIfPresent();

    var equipStamped = ctxState.stampedDataUrl || '';
    var workerStamped = ctxState.workerRawImage ? buildStampedPhotoDataUrl(ctxState.workerRawImage, 'WORKER') : '';

    var btn = $('scanSubmitBtn');
    btn.disabled = true;
    btn.textContent = (equipStamped || workerStamped) ? 'Uploading Photo & Saving...' : 'Saving...';

    api.submitScan({
      techToken: ctxState.techToken || '',
      token: (appState.session && appState.session.token) || '',
      globalNo: ctxState.equipment.globalNo,
      qtyId: ctxState.equipment.qtyId,
      mode: ctxState.mode,
      name: name,
      department: technician.department || '',
      remarks: $('scanRemarks').value.trim(),
      photoBase64: equipStamped,
      workerPhotoBase64: workerStamped,
      photoMimeType: 'image/jpeg',
      clientTimestampDisplay: ctxState.capturedTimestampDisplay,
      clientIso: ctxState.capturedIso
    }).then(function (res) {
      if (!res || !res.success) {
        btn.disabled = false;
        btn.textContent = ctxState.mode === 'EXIT' ? 'Confirm & Save Equipment EXIT' : 'Confirm & Save Equipment IN';
        $('scanSubmitFeedback').innerHTML = '<div class="alert alert-error">' + escHtml((res && res.error) || 'Failed to save entry.') + '</div>';
        return;
      }

      ctxState.rawImage = null;
      ctxState.workerRawImage = null;
      ctxState.stampedDataUrl = '';
      if (res.scanState && res.scanState.success) {
        renderScanForm(res.scanState);
        var banner = document.createElement('div');
        banner.className = 'alert alert-success';
        banner.innerHTML = '<strong>Saved ' + escHtml(res.mode) + ' Record (' + escHtml(res.trackId) + ')</strong> by <strong>' + escHtml(name) + '</strong> at <strong>' + escHtml(res.timestampDisplay) + '</strong>!';
        $('scanBody').insertBefore(banner, $('scanBody').firstChild);
      } else {
        openScanScreen(ctxState.equipment.globalNo, ctxState.equipment.qtyId);
      }
    }).catch(function (err) {
      btn.disabled = false;
      btn.textContent = ctxState.mode === 'EXIT' ? 'Confirm & Save Equipment EXIT' : 'Confirm & Save Equipment IN';
      $('scanSubmitFeedback').innerHTML = '<div class="alert alert-error">' + escHtml(err.message || 'Submit failed.') + '</div>';
    });
  }
})();
