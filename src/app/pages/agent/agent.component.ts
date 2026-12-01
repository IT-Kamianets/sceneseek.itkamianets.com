import { Component, OnDestroy, PLATFORM_ID, computed, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { RouterLink } from '@angular/router';
import { LanguageService, TranslateDirective, TranslateService } from '@wawjs/ngx-translate';
import { SceneSeekAgentService } from '../../feature/agent/agent.service';
import { FirebaseAuthService } from '../../feature/firebase-auth/firebase-auth.service';
import {
	SearchHistoryService,
	type SearchHistoryEntry,
} from '../../feature/search-history/search-history.service';
import { SavedScenesService, type SavedScene } from '../../feature/saved-scenes/saved-scenes.service';
import type { CommonsVideo } from '../../feature/wikimedia-commons/wikimedia-commons.service';

interface AgentMessage {
	id: number;
	role: 'user' | 'assistant';
	text: string;
	videos?: CommonsVideo[];
	imageName?: string;
}

interface AgentImageSelection {
	file: File;
	previewUrl: string;
}

interface SpeechRecognitionLike {
	lang: string;
	interimResults: boolean;
	maxAlternatives: number;
	onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
	onerror: ((event: { error: string }) => void) | null;
	onend: (() => void) | null;
	start(): void;
	stop(): void;
	abort(): void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | undefined {
	if (typeof window === 'undefined') return undefined;
	const browser = window as Window & {
		SpeechRecognition?: SpeechRecognitionConstructor;
		webkitSpeechRecognition?: SpeechRecognitionConstructor;
	};
	return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

const MAX_IMAGE_SIZE = 10 * 1024 * 1024;
const SUPPORTED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

@Component({
	selector: 'app-agent',
	imports: [RouterLink, TranslateDirective],
	templateUrl: './agent.component.html',
	styleUrl: './agent.component.scss',
})
export class AgentComponent implements OnDestroy {
	protected readonly auth = inject(FirebaseAuthService);
	protected readonly agent = inject(SceneSeekAgentService);
	protected readonly savedScenes = inject(SavedScenesService);
	protected readonly searchHistory = inject(SearchHistoryService);
	protected readonly prompt = signal('');
	protected readonly messages = signal<AgentMessage[]>([]);
	protected readonly pending = signal(false);
	protected readonly errorMessage = signal('');
	protected readonly selectedImage = signal<AgentImageSelection | null>(null);
	protected readonly isListening = signal(false);
	protected readonly voiceSupported = isPlatformBrowser(inject(PLATFORM_ID)) &&
		Boolean(getSpeechRecognitionConstructor());
	protected readonly recentSearches = computed(() => this.searchHistory.entries().slice(0, 6));
	private readonly _language = inject(LanguageService);
	private readonly _translate = inject(TranslateService);
	private readonly _platformId = inject(PLATFORM_ID);
	private _nextMessageId = 0;
	private _recognition: SpeechRecognitionLike | null = null;
	private readonly _historyReady: Promise<void>;

	constructor() {
		this._historyReady = this.auth.waitUntilReady().then(async () => {
			if (this.auth.user()) {
				await this.searchHistory.load().catch(() => undefined);
			}
		});
		void this.savedScenes.load().catch(() => undefined);
	}

	ngOnDestroy() {
		if (this._recognition) {
			this._recognition.onend = null;
			this._recognition.abort();
		}
		this._releaseSelectedImage();
	}

	protected onPromptChange(event: Event) {
		this.prompt.set((event.target as HTMLTextAreaElement).value);
	}

	protected translateText(text: string) {
		return this._translate.translate(text)();
	}

	protected onImageSelected(event: Event) {
		const input = event.target as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;

		this.errorMessage.set('');
		if (!SUPPORTED_IMAGE_TYPES.has(file.type)) {
			this.errorMessage.set('Choose a JPG, PNG, or WebP image.');
			input.value = '';
			return;
		}
		if (file.size > MAX_IMAGE_SIZE) {
			this.errorMessage.set('Image must be smaller than 10 MB.');
			input.value = '';
			return;
		}

		this._releaseSelectedImage();
		this.selectedImage.set({ file, previewUrl: URL.createObjectURL(file) });
	}

	protected removeImage(input: HTMLInputElement) {
		this._releaseSelectedImage();
		input.value = '';
	}

	protected onVoiceSearch() {
		if (this.isListening()) {
			this._recognition?.stop();
			return;
		}

		const SpeechRecognition = getSpeechRecognitionConstructor();
		if (!SpeechRecognition) {
			this.errorMessage.set('Voice search is unavailable in this browser.');
			return;
		}

		const recognition = new SpeechRecognition();
		recognition.lang = this._language.language() === 'ua' ? 'uk-UA' : 'en-US';
		recognition.interimResults = false;
		recognition.maxAlternatives = 1;
		let recognized = false;
		recognition.onresult = (event) => {
			const transcript = event.results[0]?.[0]?.transcript.trim();
			if (!transcript) return;
			recognized = true;
			this.prompt.set(transcript);
			void this._submitSearch(transcript, 'voice', this.selectedImage()?.file ?? null);
		};
		recognition.onerror = (event) => {
			if (event.error === 'aborted') return;
			this.errorMessage.set(
				event.error === 'not-allowed'
					? 'Allow microphone access to use voice search.'
					: 'Could not recognize your search. Please try again.',
			);
		};
		recognition.onend = () => {
			this.isListening.set(false);
			if (!recognized && !this.errorMessage()) {
				this.errorMessage.set('Could not recognize your search. Please try again.');
			}
			if (this._recognition === recognition) this._recognition = null;
		};

		this._recognition = recognition;
		this.errorMessage.set('');
		this.isListening.set(true);
		try {
			recognition.start();
		} catch {
			this.isListening.set(false);
			this._recognition = null;
			this.errorMessage.set('Could not start the microphone. Please try again.');
		}
	}

	protected onSubmit(event: Event) {
		event.preventDefault();
		void this._submitSearch(this.prompt(), 'text', this.selectedImage()?.file ?? null);
	}

	protected repeatSearch(entry: SearchHistoryEntry) {
		if (entry.hasImage) {
			this.prompt.set(['Пошук за фото', 'Image search'].includes(entry.query) ? '' : entry.query);
			this.errorMessage.set('Attach the image again to repeat this search.');
			return;
		}
		void this._submitSearch(entry.query, 'text', null);
	}

	protected toggleSaved(video: CommonsVideo) {
		const scene: SavedScene = {
			...video,
			provider: 'Wikimedia Commons',
			videoMimeType: video.videoMimeType,
		};
		void this.savedScenes.toggle(scene);
	}

	private async _submitSearch(text: string, inputMethod: 'text' | 'voice', imageFile: File | null) {
		const query = text.trim();
		if ((!query && !imageFile) || this.pending()) return;
		if (!this.auth.user()) {
			this.errorMessage.set('Sign in to use the SceneSeek agent.');
			return;
		}

		const requestText = query || this._imagePrompt();
		const historyQuery = query || this._imageHistoryLabel();
		this.errorMessage.set('');
		this.pending.set(true);
		try {
			const image = imageFile ? await this._readImage(imageFile) : undefined;
			const selected = this.selectedImage();
			this.prompt.set('');
			this.messages.update((current) => [
				...current,
				this._message('user', requestText, undefined, imageFile ? selected?.file.name : undefined),
			]);
			if (imageFile) this._releaseSelectedImage();

			const result = await this.agent.search(requestText, image);
			await this._historyReady;
			await this.searchHistory.record({
				query: historyQuery,
				durationFilter: 'any',
				orientationFilter: 'any',
				qualityFilter: 'any',
				sortOrder: 'relevance',
				category: 'for-you',
				inputMethod,
				hasImage: Boolean(imageFile),
			}).catch(() => undefined);
			this.messages.update((current) => [
				...current,
				this._message('assistant', result.message, result.videos),
			]);
		} catch (error) {
			this.errorMessage.set(
				error instanceof Error
					? error.message
					: 'The SceneSeek agent could not complete the search.',
			);
		} finally {
			this.pending.set(false);
		}
	}

	private _readImage(file: File): Promise<{ mimeType: string; data: string }> {
		if (!isPlatformBrowser(this._platformId)) {
			return Promise.reject(new Error('The image search is available in a browser.'));
		}
		return new Promise((resolve, reject) => {
			const reader = new FileReader();
			reader.onerror = () => reject(new Error('Could not read the selected image. Choose it again.'));
			reader.onload = () => {
				if (typeof reader.result !== 'string') {
					reject(new Error('Could not read the selected image. Choose it again.'));
					return;
				}
				const separator = reader.result.indexOf(',');
				const data = separator >= 0 ? reader.result.slice(separator + 1) : '';
				if (!data) {
					reject(new Error('Could not read the selected image. Choose it again.'));
					return;
				}
				resolve({ mimeType: file.type, data });
			};
			reader.readAsDataURL(file);
		});
	}

	private _releaseSelectedImage() {
		const selected = this.selectedImage();
		if (selected && typeof URL !== 'undefined') URL.revokeObjectURL(selected.previewUrl);
		this.selectedImage.set(null);
	}

	private _imagePrompt(): string {
		return this._language.language() === 'ua'
			? 'Знайди відео зі сценами, схожими на це фото.'
			: 'Find video footage with scenes similar to this photo.';
	}

	private _imageHistoryLabel(): string {
		return this._language.language() === 'ua' ? 'Пошук за фото' : 'Image search';
	}

	private _message(
		role: AgentMessage['role'],
		text: string,
		videos?: CommonsVideo[],
		imageName?: string,
	): AgentMessage {
		return {
			id: this._nextMessageId++,
			role,
			text,
			...(videos?.length ? { videos } : {}),
			...(imageName ? { imageName } : {}),
		};
	}
}
