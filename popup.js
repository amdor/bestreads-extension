// popup.js
function setStatus(text) {
	const s = document.getElementById("status");
	s.textContent = text || "";
}

function renderGenreList() {
	const genreListDiv = document.getElementById("genreList");
	genreListDiv.innerHTML = "";

	chrome.storage.local.get(["scannedBooks"], result => {
		if (!result.scannedBooks || Object.keys(result.scannedBooks).length === 0) {
			genreListDiv.innerHTML = "<p style='font-size: 12px; color: #999'>No scanned books yet</p>";
			return;
		}

		const genres = result.scannedBooks;
		let html = "<div style='font-size: 12px'>";

		Object.entries(genres)
			.sort(([, a], [, b]) => b.books.length - a.books.length)
			.forEach(([genre, books]) => {
				html += `<div style='margin-bottom: 8px; padding: 6px; background: #f5f5f5; border-radius: 4px'>`;
				html += `<strong>${genre}</strong>`;
				html += `<div style='font-size: 11px; color: #666'>Avg: ${books.genreRating} (${books.books.length} books)</div>`;
				html += `</div>`;
			});

		html += "</div>";
		genreListDiv.innerHTML = html;
	});
}

function renderRecommendation() {
	const recBox = document.getElementById("recommendationBox");
	const recCover = document.getElementById("recommendationCover");
	const recTitle = document.getElementById("recommendationTitle");
	const recAuthor = document.getElementById("recommendationAuthor");

	chrome.storage.local.get(["recommendations"], result => {
		if (!result.recommendations?.length) {
			recBox.style.display = "none";
			return;
		}

		// Pick a random recommendation
		const rec = result.recommendations[Math.floor(Math.random() * result.recommendations.length)];
		recTitle.textContent = rec.title;
		recAuthor.textContent = rec.author;
		recCover.src = rec.coverUrl;
		recBox.style.display = "block";
	});
}

document.addEventListener("DOMContentLoaded", () => {
	const openBtn = document.getElementById("open");
	const scanBtn = document.getElementById("scan");
	const recommendBtn = document.getElementById("recommend");
	const pagesInput = document.getElementById("pagesInput");

	let currentTabUrl = "";

	// Initial render of genre list
	renderGenreList();
	renderRecommendation();

	// Listen for status updates from content script
	chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
		if (msg && msg.type === "scanStatus") {
			setStatus(msg.message);
		}
	});

	function isGoodreadsUrl(url) {
		return /https?:\/\/(www\.)?goodreads\.com\//.test(url);
	}

	function updateOpenBtn(tabUrl) {
		if (!isGoodreadsUrl(tabUrl)) {
			openBtn.style.display = "";
			scanBtn.style.display = "none";
			recommendBtn.style.display = "none";
			openBtn.onclick = () => {
				chrome.tabs.create({ url: "https://www.goodreads.com/" });
			};
		} else {
			openBtn.style.display = "none";
			scanBtn.style.display = "";
			recommendBtn.style.display = "";
			openBtn.onclick = null;
		}
	}

	function scanBooks() {
		chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
			const tab = tabs && tabs[0];
			if (!tab) return;

			const sendScanMessage = () => {
				chrome.storage.local.clear();
				renderGenreList();
				renderRecommendation();
				chrome.tabs.sendMessage(
					tab.id,
					{ type: "scanMyBooks", pages: parseInt(pagesInput.value) || 1 },
					response => {
						if (chrome.runtime.lastError) {
							setStatus("Error: Content script not ready");
							console.error(chrome.runtime.lastError);
						} else if (response?.booksByGenre) {
							chrome.storage.local.set({ scannedBooks: response.booksByGenre }, () => {
								setStatus(`Scanned ${Object.keys(response.booksByGenre).length} genres`);
								console.log("Scanned books:", response.booksByGenre);
								renderGenreList();
							});
						}
					}
				);
			};

			const isMyBooksPage = /goodreads\.com\/review\/list/.test(tab.url);

			if (!isMyBooksPage) {
				setStatus("Navigating to My Books...");
				// Navigate to My Books
				chrome.scripting.executeScript({
					target: { tabId: tab.id },
					func: () => {
						const myBooksLink = document.querySelector(
							'li.siteHeader__topLevelItem a[href*="/review/list"]'
						);
						if (myBooksLink) {
							myBooksLink.click();
						} else {
							window.location.href = "https://www.goodreads.com/review/list";
						}
					},
				});

				// Wait for page to load, then trigger scan
				setTimeout(() => {
					sendScanMessage();
				}, 3000);
				return;
			}

			// Already on My Books page, scan immediately
			setStatus("Scanning...");
			sendScanMessage();
		});
	}

	chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
		const tab = tabs && tabs[0];
		currentTabUrl = tab ? tab.url : "";
		updateOpenBtn(currentTabUrl);
	});

	scanBtn.onclick = scanBooks;

	let unhappyCounter = 0;
	recommendBtn.onclick = async () => {
		unhappyCounter++;
		// Get top genres from storage
		const { scannedBooks } = await chrome.storage.local.get(["scannedBooks"]);
		if (!scannedBooks || Object.keys(scannedBooks).length === 0) {
			setStatus("No scanned books. Scan first!");
			return;
		}
		const persistedRecommendations = await chrome.storage.local.get(["recommendations"]);
		if (persistedRecommendations?.recommendations.length > 0) {
			renderRecommendation();
			return;
		}

		const topGenres = Object.entries(scannedBooks)
			.sort(([, a], [, b]) => b.overallRating - a.overallRating)
			.slice(0, 5) // Get top 5 genres
			.map(([genre]) => genre);

		setStatus(`Searching for recommendations...`);

		chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
			const tab = tabs && tabs[0];
			if (!tab) return;

			chrome.tabs.sendMessage(tab.id, { type: "getRecommendations", genres: topGenres }, response => {
				if (chrome.runtime.lastError) {
					setStatus("Error: Content script not ready");
					console.error(chrome.runtime.lastError);
				} else if (response?.recommendations) {
					setStatus(`Found ${response.recommendations.length} recommended books`);
					console.log("Recommendations:", response.recommendations);
					// Store recommendations
					chrome.storage.local.set({ recommendations: response.recommendations }, () => {
						renderRecommendation();
					});
				}
			});
		});
	};
});
