import { Component, OnDestroy, PLATFORM_ID, computed, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { LanguageService, TranslateDirective, TranslateService } from '@wawjs/ngx-translate';
import { SceneSeekAgentService } from '../../feature/agent/agent.service';
import { AgentHistoryService, type AgentConversation, type AgentConversationMessage } from '../../feature/agent/agent-history.service';
import { FirebaseAuthService } from '../../feature/firebase-auth/firebase-auth.service';
import { SavedScenesService, type SavedScene } from '../../feature/saved-scenes/saved-scenes.service';
import { VideoDownloadService } from '../../feature/video-download/video-download.service';
import type { CommonsVideo } from '../../feature/wikimedia-commons/wikimedia-commons.service';

interface AgentImageSelection {
	file: File;
	previewUrl: string;
}

const MAX_IMAGE_SIZE = 10 * 1024 * 1024;
const SUPPORTED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

interface SpeechRecognitionLike {
	lang: string;
	interimResults: boolean;
	maxAlternatives: number;
	onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
	onerror: ((event: { error: string }) => void) | null;
	onend: (() => void) | null;
	start(): void;
	stop(): void;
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

@Component({
	selector: 'app-agent',
	imports: [TranslateDirective],
	templateUrl: './agent.component.html',
	styleUrl: './agent.component.scss',
})
export class AgentComponent implements OnDestroy {
	protected readonly auth = inject(FirebaseAuthService);
	protected readonly agent = inject(SceneSeekAgentService);
	protected readonly history = inject(AgentHistoryService);
	protected readonly savedScenes = inject(SavedScenesService);
	protected readonly downloads = inject(VideoDownloadService);
	private readonly _language = inject(LanguageService);
	protected readonly prompt = signal('');
	protected readonly messages = this.history.messages;
	protected readonly pending = signal(false);
	protected readonly voiceSupported = signal(false);
	protected readonly isListening = signal(false);
	protected readonly errorMessage = signal('');
	protected readonly selectedImage = signal<AgentImageSelection | null>(null);
	protected readonly activeConversationId = this.history.activeConversationId;
	protected readonly activeProjectId = signal<string | null>(null);
	protected readonly sidebarCollapsed = signal(true);
	protected readonly projectName = signal('');
	protected readonly starterPrompts = [
		'Suggest 5 short video topics about travel',
		'Plan a 30-second video about a rainy city',
		'Suggest shots and a visual mood for a product video',
	];
	protected readonly visibleConversations = computed(() => {
		const projectId = this.activeProjectId();
		return this.history.conversations().filter((chat) => projectId === null || chat.projectId === projectId);
	});
	private readonly _translate = inject(TranslateService);
	private readonly _platformId = inject(PLATFORM_ID);
	private _nextMessageId = 0;
	private _recognition: SpeechRecognitionLike | null = null;
	private readonly _historyReady: Promise<void>;

	constructor() {
		this.voiceSupported.set(isPlatformBrowser(this._platformId) && !!getSpeechRecognitionConstructor());
		this._historyReady = this.auth.ensureAnonymousUser().then(async () => {
			await Promise.all([this.history.load(), this.savedScenes.load()]);
			const userId = this.auth.user()?.uid;
			const storedConversationId = userId ? this._readActiveConversationId(userId) : null;
			const conversationId = storedConversationId ?? this.history.activeConversationId();
			if (!conversationId) {
				this.history.activeConversationId.set(null);
				this.messages.set([]);
				this.agent.startConversation();
				return;
			}
			this.history.activeConversationId.set(conversationId);
			const conversation = this.history.conversations().find((item) => item.id === conversationId);
			if (conversation) {
				this.activeProjectId.set(conversation.projectId);
				try {
					await this.history.loadMessages(conversationId);
					this._nextMessageId = this.messages().reduce((highest, message) => Math.max(highest, message.id), 0) + 1;
					this.agent.startConversation(this.messages());
				} catch {
					this.history.message.set('Could not load this chat. Check Firestore access rules.');
				}
			} else if (!this.history.message()) {
				this.history.activeConversationId.set(null);
				if (userId) this._writeActiveConversationId(userId, null);
				this.messages.set([]);
				this.agent.startConversation();
			}
		}).catch(() => undefined);
	}

	ngOnDestroy() {
		this._recognition?.stop();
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

	protected onSubmit(event: Event) {
		event.preventDefault();
		void this._submitSearch(this.prompt(), this.selectedImage()?.file ?? null);
	}

	protected onVoiceInput() {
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
		recognition.onresult = (event) => {
			const transcript = event.results[0]?.[0]?.transcript.trim();
			if (transcript) {
				this.prompt.set(transcript);
				this.errorMessage.set('');
				void this._submitSearch(transcript, this.selectedImage()?.file ?? null);
			}
		};
		recognition.onerror = (event) => {
			if (event.error !== 'aborted') {
				this.errorMessage.set(
					event.error === 'not-allowed'
						? 'Allow microphone access to use voice search.'
						: 'Could not recognize your search. Please try again.',
				);
			}
		};
		recognition.onend = () => {
			this.isListening.set(false);
			if (this._recognition === recognition) this._recognition = null;
		};

		this._recognition = recognition;
		this.isListening.set(true);
		this.errorMessage.set('');
		try {
			recognition.start();
		} catch {
			this.isListening.set(false);
			this._recognition = null;
			this.errorMessage.set('Could not start the microphone. Please try again.');
		}
	}

	protected useStarterPrompt(prompt: string) {
		const localizedPrompt = this.translateText(prompt);
		this.prompt.set(localizedPrompt);
		void this._submitSearch(localizedPrompt, null);
	}

	protected newConversation() {
		this._setActiveConversation(null);
		this.messages.set([]);
		this.agent.startConversation();
		this.errorMessage.set('');
	}

	protected async openConversation(conversation: AgentConversation) {
		this._setActiveConversation(conversation.id);
		this.messages.set([]);
		this.agent.startConversation();
		this.errorMessage.set('');
		try {
			await this.history.loadMessages(conversation.id);
			this._nextMessageId = this.messages().reduce((highest, message) => Math.max(highest, message.id), 0) + 1;
			this.agent.startConversation(this.messages());
		} catch {
			this.errorMessage.set('Could not load this chat. Check Firestore access rules.');
		}
	}

	protected async createProject() {
		const title = this.projectName().trim();
		if (!title) return;
		try {
			const project = await this.history.createProject(title);
			this.activeProjectId.set(project.id);
			this.projectName.set('');
		} catch {
			this.errorMessage.set('Could not create a project. Check Firestore access rules.');
		}
	}

	protected setProjectName(event: Event) {
		this.projectName.set((event.target as HTMLInputElement).value);
	}

	protected toggleSidebar() {
		this.sidebarCollapsed.update((collapsed) => !collapsed);
	}

	protected selectProject(projectId: string | null) {
		this.activeProjectId.set(projectId);
		const active = this.history.conversations().find((chat) => chat.id === this.activeConversationId());
		if (active && active.projectId !== projectId) {
			this._setActiveConversation(null);
			this.messages.set([]);
			this.agent.startConversation();
		}
	}

	protected async deleteConversation(conversation: AgentConversation, event: Event) {
		event.stopPropagation();
		try {
			await this.history.deleteConversation(conversation.id);
			if (this.activeConversationId() === conversation.id) {
				this._setActiveConversation(null);
				this.messages.set([]);
				this.agent.startConversation();
			}
		} catch {
			this.errorMessage.set('Could not delete this chat. Please try again.');
		}
	}

	protected toggleSaved(video: CommonsVideo) {
		const scene: SavedScene = {
			...video,
			provider: 'Wikimedia Commons',
			videoMimeType: video.videoMimeType,
		};
		void this.savedScenes.toggle(scene);
	}

	protected downloadVideo(video: CommonsVideo) {
		void this.downloads.download(video).catch(() => undefined);
	}

	private async _submitSearch(text: string, imageFile: File | null) {
		const query = text.trim();
		if ((!query && !imageFile) || this.pending()) return;
		if (!this.auth.user()) {
			this.errorMessage.set('Sign in to use the SceneSeek agent.');
			return;
		}

		const requestText = query || this._imagePrompt();
		this.errorMessage.set('');
		this.pending.set(true);
		try {
			await this._historyReady;
			if (!this.activeConversationId()) {
				const conversation = await this.history.createConversation(this.translateText('New chat'), this.activeProjectId());
				this._setActiveConversation(conversation.id);
			}
			const conversationId = this.activeConversationId();
			if (!conversationId) throw new Error('Could not create an agent chat. Check Firestore access rules.');
			const image = imageFile ? await this._readImage(imageFile) : undefined;
			const selected = this.selectedImage();
			this.prompt.set('');
			const userMessage = this._message('user', requestText, undefined, imageFile ? selected?.file.name : undefined);
			this.messages.update((current) => [...current, userMessage]);
			const conversation = this.history.conversations().find((item) => item.id === conversationId);
			const title = this.messages().length <= 1 ? this._chatTitle(requestText) : conversation?.title ?? this.translateText('New chat');
			await this.history.saveMessage(conversationId, userMessage, title).catch(() => {
				this.history.message.set('Chat could not be saved. Check Firestore access rules.');
			});
			if (imageFile) this._releaseSelectedImage();

			const result = await this.agent.search(requestText, image);
			const assistantMessage = this._message('assistant', result.message, result.videos);
			this.messages.update((current) => [...current, assistantMessage]);
			await this.history.saveMessage(conversationId, assistantMessage, title).catch(() => {
				this.history.message.set('Chat could not be saved. Check Firestore access rules.');
			});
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

	private _setActiveConversation(conversationId: string | null) {
		this.history.activeConversationId.set(conversationId);
		const userId = this.auth.user()?.uid;
		if (userId) this._writeActiveConversationId(userId, conversationId);
	}

	private _readActiveConversationId(userId: string): string | null {
		if (!isPlatformBrowser(this._platformId)) return null;
		try {
			return window.sessionStorage.getItem(this._activeConversationStorageKey(userId));
		} catch {
			return null;
		}
	}

	private _writeActiveConversationId(userId: string, conversationId: string | null) {
		if (!isPlatformBrowser(this._platformId)) return;
		try {
			const key = this._activeConversationStorageKey(userId);
			if (conversationId) window.sessionStorage.setItem(key, conversationId);
			else window.sessionStorage.removeItem(key);
		} catch {
			// The in-memory signal still keeps the active chat while navigating in the app.
		}
	}

	private _activeConversationStorageKey(userId: string) {
		return `sceneseek.agent.active-chat.v1:${userId}`;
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

	private _chatTitle(text: string): string {
		const normalized = text.replace(/\s+/gu, ' ').trim();
		return normalized.length > 42 ? `${normalized.slice(0, 39)}…` : normalized || this.translateText('New chat');
	}

	private _message(
		role: AgentConversationMessage['role'],
		text: string,
		videos?: CommonsVideo[],
		imageName?: string,
	): AgentConversationMessage {
		return {
			id: this._nextMessageId++,
			role,
			text,
			createdAt: Date.now(),
			...(videos?.length ? { videos } : {}),
			...(imageName ? { imageName } : {}),
		};
	}
}
