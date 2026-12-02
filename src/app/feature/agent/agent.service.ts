import { PLATFORM_ID, Service, inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import type { Part } from 'firebase/ai';
import { FirebaseAuthService } from '../firebase-auth/firebase-auth.service';
import { WikimediaCommonsService, type CommonsVideo } from '../wikimedia-commons/wikimedia-commons.service';
import { environment } from '../../../environments/environment';

export interface AgentSearchResult {
	message: string;
	searchQuery: string;
	videos: CommonsVideo[];
}

export interface AgentImageInput {
	mimeType: string;
	data: string;
}

const SEARCH_TOOL_NAME = 'search_wikimedia_videos';
const MAX_SEARCH_QUERY_LENGTH = 160;
const MAX_AGENT_RESULTS = 8;

@Service()
export class SceneSeekAgentService {
	private readonly _platformId = inject(PLATFORM_ID);
	private readonly _auth = inject(FirebaseAuthService);
	private readonly _commons = inject(WikimediaCommonsService);
	private _chatUserUid = '';
	private _conversationHistory: Array<{ role: 'user' | 'model'; parts: Array<{ type: 'text'; text: string }> }> = [];
	private _lastSearchQuery = '';
	private _lastVideos: CommonsVideo[] = [];
	readonly isConfigured = Boolean(
		environment.firebase.apiKey && environment.firebase.projectId && environment.firebase.appId,
	);
	private _appCheckInitialized = false;

	startConversation(history: Array<{ role: 'user' | 'assistant'; text: string }> = []) {
		const normalized: Array<{ role: 'user' | 'assistant'; text: string }> = [];
		for (const message of history) {
			const previous = normalized.at(-1);
			if (message.role === 'user') {
				if (previous?.role === 'user') normalized.pop();
				normalized.push(message);
			} else if (previous?.role === 'user') {
				normalized.push(message);
			}
		}
		if (normalized.at(-1)?.role === 'user') normalized.pop();
		this._conversationHistory = normalized.map((message) => ({
			role: message.role === 'assistant' ? 'model' : 'user',
			parts: [{ type: 'text', text: message.text }],
		}));
	}

	async search(message: string, image?: AgentImageInput): Promise<AgentSearchResult> {
		if (!isPlatformBrowser(this._platformId)) {
			throw new Error('The SceneSeek agent is available in a browser.');
		}
		if (!this.isConfigured) {
			throw new Error('Firebase AI Logic is not configured for this app yet.');
		}
		const user = await this._auth.ensureAnonymousUser();
		const userUid = user.uid;
		if (this._chatUserUid && this._chatUserUid !== userUid) {
			this._conversationHistory = [];
		}
		this._chatUserUid = userUid;
		const { Capacitor } = await import('@capacitor/core');
		const isNativePlatform = Capacitor.isNativePlatform();
		if (environment.production && !environment.firebase.appCheckSiteKey.trim()) {
			throw new Error('Add the reCAPTCHA Enterprise site key to the Firebase app settings first.');
		}

		this._lastSearchQuery = '';
		this._lastVideos = [];
		try {
			const [appSdk, aiSdk] = await Promise.all([import('firebase/app'), import('firebase/ai')]);
			const app = appSdk.getApps()[0] ?? appSdk.initializeApp(environment.firebase);
			await this._initializeAppCheck(app, isNativePlatform);
			const ai = aiSdk.getAI(app, { backend: new aiSdk.GoogleAIBackend() });
			const model = aiSdk.getGenerativeModel(ai, {
				model: 'gemini-3.5-flash-lite',
				systemInstruction:
					`You are SceneSeek, a creative video copilot. Help with footage discovery and creative video planning.

For footage discovery, use the search_wikimedia_videos tool when the user asks to find, match, or browse real clips, or asks for footage to support an idea. If the user includes an image for a footage search, inspect its visible subjects, setting, lighting, colors, and motion, then make a concise English query. Report only real returned results; never invent clips, links, creators, quality, or licenses.

For pure brainstorming or planning, answer directly without searching. Structure the response in plain text with localized section labels and line breaks; do not use Markdown symbols. Use only the user's language, never bilingual labels. For multiple theme suggestions, give up to three distinct options. For each option, include a title, a concise concept and hook, a short 3-beat script, 3-5 practical shots, and one or two filming/editing tips. For one developed video idea, use these sections in the user's language: ТЕМА, КОНЦЕПЦІЯ, ХУК, КОРОТКИЙ СЦЕНАРІЙ, ПЛАН КАДРІВ, ПОРАДИ ДЛЯ ЗЙОМКИ, МОНТАЖ (or their equivalents in the user's language). Keep each section concise and the script and shots practical. Use the requested duration and platform; if neither is given, assume a 30-second social video. For simple follow-up questions, answer naturally without forcing every section. If key context is missing, make a sensible assumption or ask one short question.

Clearly distinguish creative suggestions from existing footage. Reply in the user's language, keep advice concrete and easy to apply, and do not claim SceneSeek can generate or edit a finished video.`,
				tools: [
					{
						functionDeclarations: [
							{
								name: SEARCH_TOOL_NAME,
								description:
									'Search Wikimedia Commons for real video files matching the described visual scene.',
								parameters: {
									type: aiSdk.SchemaType.OBJECT,
									properties: {
										query: {
											type: aiSdk.SchemaType.STRING,
											description: 'A concise English query describing visible subjects, setting, light, and motion.',
										},
									},
									required: ['query'],
								},
								functionReference: async (args: { query?: string }) => {
									const query = typeof args.query === 'string'
										? args.query.trim().slice(0, MAX_SEARCH_QUERY_LENGTH)
										: '';
									this._lastSearchQuery = query;
									this._lastVideos = query
										? (await this._commons.searchVideos(query)).slice(0, MAX_AGENT_RESULTS)
										: [];
									return {
										count: this._lastVideos.length,
										results: this._lastVideos.map((video) => ({
											title: video.title,
											duration: video.duration,
											quality: video.quality,
											orientation: video.orientation,
											author: video.authorName,
											license: video.licenseName,
											sourceUrl: video.sourcePageUrl,
										})),
									};
								},
							},
						],
					},
				],
				toolConfig: {
					functionCallingConfig: {
						mode: aiSdk.FunctionCallingMode.AUTO,
					},
				},
			});

			const chatSession = model.startChat({ history: this._conversationHistory });
			const responseLanguage = /[\u0400-\u04ff]/u.test(message) ? 'Ukrainian' : 'English';
			const languageInstruction = `IMPORTANT: The latest user message is in ${responseLanguage}. Reply entirely in ${responseLanguage}, including headings and labels. The latest message language overrides earlier conversation history and the app interface language. Do not switch languages.`;
			const request: Part[] = [{ type: 'text', text: `${message}\n\n${languageInstruction}` }];
			if (image) {
				request.push({ type: 'inlineData', inlineData: image });
			}
			const response = await chatSession.sendMessage(request);
			const answer = response.response.text().trim();
			const responseMessage = answer || this._fallbackSummary(this._lastVideos.length, message);
			this._conversationHistory = [
				...this._conversationHistory,
				{ role: 'user', parts: [{ type: 'text', text: message }] },
				{ role: 'model', parts: [{ type: 'text', text: responseMessage }] },
			];
			return {
				message: responseMessage,
				searchQuery: this._lastSearchQuery,
				videos: this._lastVideos,
			};
		} catch (error) {
			throw new Error(this._friendlyError(error, isNativePlatform));
		}
	}

	private async _initializeAppCheck(
		app: import('firebase/app').FirebaseApp,
		isNativePlatform: boolean,
	) {
		const siteKey = environment.firebase.appCheckSiteKey.trim();
		if (this._appCheckInitialized) {
			return;
		}
		const appCheckSdk = await import('firebase/app-check');
		// Capacitor's native plugin uses Play Integrity on Android, which requires
		// Play Console setup. Keep its debug provider for local builds, but use the
		// already-registered web reCAPTCHA Enterprise provider for production WebViews.
		if (isNativePlatform && !environment.production) {
			const { FirebaseAppCheck } = await import('@capacitor-firebase/app-check');
			await FirebaseAppCheck.initialize({
				debugToken: true,
				isTokenAutoRefreshEnabled: true,
			});
			const provider = new appCheckSdk.CustomProvider({
				getToken: async () => {
					const result = await FirebaseAppCheck.getToken({ forceRefresh: false });
					if (!result.expireTimeMillis) {
						throw new Error('The native App Check token did not include an expiration time.');
					}
					return { token: result.token, expireTimeMillis: result.expireTimeMillis };
				},
			});
			appCheckSdk.initializeAppCheck(app, {
				provider,
				isTokenAutoRefreshEnabled: true,
			});
			this._appCheckInitialized = true;
			return;
		}
		if (!environment.production) {
			(globalThis as typeof globalThis & { FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean }).FIREBASE_APPCHECK_DEBUG_TOKEN = true;
		}
		appCheckSdk.initializeAppCheck(app, {
			provider: new appCheckSdk.ReCaptchaEnterpriseProvider(siteKey || 'debug'),
			isTokenAutoRefreshEnabled: true,
		});
		this._appCheckInitialized = true;
	}

	private _friendlyError(error: unknown, isNativePlatform: boolean): string {
		const message = error instanceof Error ? error.message : '';
		if (/app.?check|403|permission denied/iu.test(message)) {
			if (isNativePlatform) {
				if (environment.production) {
					return 'Firebase App Check could not verify this app. Check that localhost is allowed for the SceneSeek reCAPTCHA Enterprise key and that the web app is registered in Firebase App Check.';
				}
				return 'Firebase App Check для Android ще не налаштований. Зареєструй Android-застосунок у Firebase та додай debug token.';
			}
			return 'Firebase App Check is not set up for SceneSeek yet. Add the web app site key and register the local debug token.';
		}
		if (/quota|429|resource exhausted/iu.test(message)) {
			return 'The Gemini free-tier limit has been reached for now. Please try again later.';
		}
		if (/AI Logic|generativelanguage|API has not been used|not enabled/iu.test(message)) {
			return 'Enable Firebase AI Logic with the Gemini Developer API in the Firebase Console, then try again.';
		}
		return message || 'The SceneSeek agent could not complete the search. Please try again.';
	}

	private _fallbackSummary(count: number, prompt: string): string {
		if (/[\u0400-\u04ff]/u.test(prompt)) {
			return count
				? `Знайдено відеофрагментів: ${count}. Відкрий джерело, щоб переглянути умови використання.`
				: 'Відповідних відео не знайдено. Спробуй додати більше деталей про сцену.';
		}
		return count
			? `Found ${count} video ${count === 1 ? 'match' : 'matches'}. Open a source page to review its usage terms.`
			: 'No matching videos found. Try adding more visual details to your description.';
	}
}
