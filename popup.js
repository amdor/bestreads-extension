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
		if (persistedRecommendations?.length > 0 && unhappyCounter < 4) {
			renderRecommendation();
			return;
		}

		const allGenresSorted = Object.entries(scannedBooks).sort(([, a], [, b]) => b.overallRating - a.overallRating);
		const topGenres = allGenresSorted.slice(0, 5).map(([genre]) => genre);

		setStatus(`Searching for recommendations...`);

		// Build message for content script. If unhappyCounter is high (>=4), use
		// loosened genre filters (pairs from top 5) and include year ranges computed
		// from scanned book years. Otherwise use top 3 genres.
		let message;
		if (unhappyCounter >= 4) {
			unhappyCounter = 0;
			// Helper: compute average year for a genre (ignore nulls)
			const avgYearFor = genre => {
				const books = scannedBooks[genre]?.books || [];
				const years = books.map(b => b.year).filter(y => Number.isFinite(y));
				if (!years.length) return null;
				return Math.round(years.reduce((s, v) => s + v, 0) / years.length);
			};

			// Build all unique pairs from top 5
			const pairs = [];
			for (let i = 0; i < topGenres.length; i++) {
				for (let j = i + 1; j < topGenres.length; j++) {
					pairs.push([topGenres[i], topGenres[j]]);
				}
			}

			// Shuffle helper and take up to 5 random pairs
			const shuffle = arr => arr.sort(() => Math.random() - 0.5);
			const chosen = shuffle(pairs).slice(0, 5);

			const combos = chosen.map(pair => {
				const y1 = avgYearFor(pair[0]);
				const y2 = avgYearFor(pair[1]);
				// If at least one genre has an average year, combine them
				let avg = null;
				if (y1 && y2) avg = Math.round((y1 + y2) / 2);
				else if (y1) avg = y1;
				else if (y2) avg = y2;

				const combo = { genres: pair };
				if (avg) {
					combo.yearFrom = avg - 10;
					combo.yearTo = avg + 10;
				}
				return combo;
			});

			message = { type: "getRecommendations", combos };
		} else {
			// strict: use top 3 genres
			const strictGenres = topGenres.slice(0, 3);
			message = { type: "getRecommendations", combos: { genres: strictGenres } };
		}

		chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
			const tab = tabs && tabs[0];
			if (!tab) return;

			chrome.tabs.sendMessage(tab.id, message, response => {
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
