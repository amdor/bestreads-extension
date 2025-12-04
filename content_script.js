// content_script.js
(function () {
	function sendStatus(message) {
		chrome.runtime.sendMessage({
			type: "scanStatus",
			message: message,
		});
	}

	// Scan My Books page and extract books by genre
	async function scanMyBooks(pages = 1) {
		const booksByGenre = {};
		let currentPage = 1;

		while (currentPage <= pages) {
			sendStatus(`Processing page ${currentPage}/${pages}...`);

			// Fetch the page content
			let url = new URL(window.location.href);
			let response;
			let html;
			let parser = new DOMParser();
			let pageDoc = currentPage === 1 ? document : null;
			if (currentPage > 1) {
				url.searchParams.set("page", currentPage);
				response = await fetch(url.toString());
				html = await response.text();
				parser = new DOMParser();
				pageDoc = parser.parseFromString(html, "text/html");
			}

			if (!pageDoc) {
				sendStatus("Failed to load page content");
				break;
			}

			// Get all book rows from the table
			const booksBody = pageDoc.querySelector("#booksBody");
			if (!booksBody) {
				sendStatus("No books body found");
				break;
			}

			const bookRows = booksBody.querySelectorAll("tr");
			sendStatus(`Found ${bookRows.length} books on page ${currentPage}`);

			// For each book, extract rating and genres
			for (const row of bookRows) {
				try {
					// Get rating
					const ratingTd = row.querySelector("td.rating");
					const ratingDiv = ratingTd ? ratingTd.querySelector("div[data-rating]") : null;
					const rating = ratingDiv ? ratingDiv.getAttribute("data-rating") : null;

					if (!rating || rating === "0") {
						sendStatus(`Book has no rating, skipping genre extraction.`);
						continue;
					}

					// Get book title link
					const titleLink = row.querySelector("td.title a");
					if (!titleLink) continue;

					const bookUrl = titleLink.href;
					const bookTitle = titleLink.title?.trim() ?? titleLink.textContent.trim();

					sendStatus(`Processing book ${bookTitle}...`);

					// Fetch book details to extract genres
					const bookResponse = await fetch(bookUrl);
					const bookHtml = await bookResponse.text();
					const bookPage = parser.parseFromString(bookHtml, "text/html");

					// Extract genres from the book page
					const genreButtons = bookPage.querySelectorAll(
						".BookPageMetadataSection__genreButton span.Button__labelItem"
					);
					const genres = Array.from(genreButtons).map(el => el.textContent.trim());

					// Add to booksByGenre map
					if (genres.length > 0) {
						for (const genre of genres) {
							if (!booksByGenre[genre]) {
								booksByGenre[genre] = { books: [], overallRating: 0, count: 0, genreRating: 0 };
							}
							// try to extract publication year from the book page
							let pubYear = null;
							const pubEl = bookPage.querySelector('[data-testid="publicationInfo"]');
							if (pubEl) {
								const m = pubEl.textContent.match(/\b(1[0-9]{3}|20[0-9]{2})\b/);
								if (m) pubYear = Number(m[0]);
							}
							booksByGenre[genre].books.push({
								title: bookTitle,
								rating: rating,
								year: pubYear,
								url: bookUrl,
							});
							if (rating) {
								booksByGenre[genre].count += 1;
								booksByGenre[genre].overallRating += parseInt(rating, 10);
								const genreRating = booksByGenre[genre].overallRating / booksByGenre[genre].count;
								booksByGenre[genre].genreRating = genreRating.toFixed(2);
							}
						}
					}
				} catch (err) {
					console.error("Error processing book:", err);
				}
			}

			currentPage++;
		}

		return booksByGenre;
	}

	// Search Open Library for book recommendations
	async function getRecommendations(genres) {
		const recommendations = [];
		const searchQuery = genres.slice(0, 3).join(" OR ");

		try {
			sendStatus(`Searching Open Library for: ${searchQuery}`);

			// Search Open Library API
			const response = await fetch(
				`https://openlibrary.org/search.json?q=subject:(${encodeURIComponent(
					'"' + genres[0] + '"' + '"' + genres[1] + '"' + '"' + genres[2] + '"'
				)})&limit=100`
			);
			const data = await response.json();

			if (data.docs && data.docs.length > 0) {
				// Filter and map results (limit to 10-20)
				const filtered = data.docs
					.filter(doc => doc.cover_i && doc.title && doc.author_name)
					.slice(0, 20)
					.map(doc => ({
						title: doc.title,
						author: doc.author_name ? doc.author_name[0] : "Unknown",
						year: doc.first_publish_year || "N/A",
						coverUrl: `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg`,
						olUrl: `https://openlibrary.org${doc.key}`,
						genres: doc.subject ? doc.subject.slice(0, 5) : [],
					}));

				recommendations.push(...filtered);
				sendStatus(`Found ${filtered.length} recommendations`);
			}
		} catch (err) {
			console.error("Error fetching recommendations:", err);
			sendStatus("Error fetching recommendations");
		}

		return recommendations;
	}

	// Respond to popup requests
	chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
		if (msg && msg.type === "scanMyBooks") {
			const pages = msg.pages || 1;
			scanMyBooks(pages).then(booksByGenre => {
				sendResponse({ booksByGenre });
			});
			return true; // Keep channel open for async response
		} else if (msg && msg.type === "getRecommendations") {
			const genres = msg.genres || [];
			getRecommendations(genres).then(recommendations => {
				sendResponse({ recommendations });
			});
			return true; // Keep channel open for async response
		}
	});
})();
