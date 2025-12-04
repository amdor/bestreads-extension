// sw.js - service worker for extension
chrome.runtime.onInstalled.addListener(() => {
	console.log("BestReads service worker installed");
});

// Receive book data from content scripts and persist
chrome.runtime.onMessage.addListener((msg, sender) => {
	if (msg && msg.type === "bookData") {
		chrome.storage.local.set({ lastBook: msg.data });
	}
});
