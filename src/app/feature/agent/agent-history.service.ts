import { PLATFORM_ID, Service, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import type { Firestore } from 'firebase/firestore';
import { environment } from '../../../environments/environment';
import { FirebaseAuthService } from '../firebase-auth/firebase-auth.service';
import type { CommonsVideo } from '../wikimedia-commons/wikimedia-commons.service';

export interface AgentConversationMessage {
	id: number;
	role: 'user' | 'assistant';
	text: string;
	createdAt: number;
	inputMethod?: 'text' | 'voice';
	imageName?: string;
	videos?: CommonsVideo[];
}

export interface AgentConversation {
	id: string;
	title: string;
	projectId: string | null;
	updatedAt: number;
}

export interface AgentProject {
	id: string;
	title: string;
	createdAt: number;
}

type FirestoreSdk = typeof import('firebase/firestore');

@Service()
export class AgentHistoryService {
	private readonly _platformId = inject(PLATFORM_ID);
	private readonly _auth = inject(FirebaseAuthService);
	private _firestorePromise: Promise<{ firestore: Firestore; sdk: FirestoreSdk }> | null = null;
	readonly conversations = signal<AgentConversation[]>([]);
	readonly projects = signal<AgentProject[]>([]);
	readonly messages = signal<AgentConversationMessage[]>([]);
	readonly activeConversationId = signal<string | null>(null);
	readonly isLoading = signal(false);
	readonly isSaving = signal(false);
	readonly message = signal('');

	async load() {
		await this._auth.waitUntilReady();
		const user = this._auth.user();
		if (!user || !isPlatformBrowser(this._platformId)) {
			this.conversations.set([]);
			this.projects.set([]);
			this.messages.set([]);
			return;
		}
		this.isLoading.set(true);
		this.message.set('');
		try {
			const { firestore, sdk } = await this._getFirestore();
			const chatsRef = sdk.collection(firestore, 'users', user.uid, 'agentChats');
			const projectsRef = sdk.collection(firestore, 'users', user.uid, 'agentProjects');
			const [chats, projects] = await Promise.allSettled([
				sdk.getDocs(sdk.query(chatsRef, sdk.orderBy('updatedAt', 'desc'), sdk.limit(100))),
				sdk.getDocs(sdk.query(projectsRef, sdk.orderBy('createdAt', 'desc'), sdk.limit(100))),
			]);
			if (chats.status === 'rejected') throw chats.reason;
			this.conversations.set(chats.value.docs.map((doc) => ({ ...doc.data(), id: doc.id }) as AgentConversation));
			if (projects.status === 'fulfilled') {
				this.projects.set(projects.value.docs.map((doc) => ({ ...doc.data(), id: doc.id }) as AgentProject));
			} else {
				this.projects.set([]);
				this.message.set('Could not load agent projects. Check Firestore access rules.');
			}
		} catch {
			this.message.set('Could not load agent chats. Check Firestore access rules.');
		} finally {
			this.isLoading.set(false);
		}
	}

	async createConversation(title: string, projectId: string | null): Promise<AgentConversation> {
		const user = this._requireUser();
		const { firestore, sdk } = await this._getFirestore();
		const ref = sdk.doc(sdk.collection(firestore, 'users', user.uid, 'agentChats'));
		const conversation: AgentConversation = { id: ref.id, title, projectId, updatedAt: Date.now() };
		await sdk.setDoc(ref, conversation);
		this.message.set('');
		this.conversations.update((items) => [conversation, ...items]);
		this.messages.set([]);
		return conversation;
	}

	async createProject(title: string): Promise<AgentProject> {
		const user = this._requireUser();
		const { firestore, sdk } = await this._getFirestore();
		const ref = sdk.doc(sdk.collection(firestore, 'users', user.uid, 'agentProjects'));
		const project: AgentProject = { id: ref.id, title, createdAt: Date.now() };
		await sdk.setDoc(ref, project);
		this.message.set('');
		this.projects.update((items) => [project, ...items]);
		return project;
	}

	async loadMessages(conversationId: string) {
		const user = this._requireUser();
		const { firestore, sdk } = await this._getFirestore();
		const ref = sdk.collection(firestore, 'users', user.uid, 'agentChats', conversationId, 'messages');
		const result = await sdk.getDocs(sdk.query(ref, sdk.orderBy('createdAt', 'asc'), sdk.limit(100)));
		this.messages.set(result.docs.map((doc) => doc.data() as AgentConversationMessage));
	}

	async saveMessage(conversationId: string, message: AgentConversationMessage, title: string) {
		const user = this._requireUser();
		const { firestore, sdk } = await this._getFirestore();
		this.isSaving.set(true);
		try {
			const chatRef = sdk.doc(firestore, 'users', user.uid, 'agentChats', conversationId);
			const messageRef = sdk.doc(sdk.collection(chatRef, 'messages'), String(message.id));
			const cleanMessage = JSON.parse(JSON.stringify(message)) as AgentConversationMessage;
			await sdk.setDoc(messageRef, cleanMessage);
			await sdk.updateDoc(chatRef, { title, updatedAt: message.createdAt });
			this.message.set('');
			this.conversations.update((items) => items
				.map((item) => item.id === conversationId ? { ...item, title, updatedAt: message.createdAt } : item)
				.sort((a, b) => b.updatedAt - a.updatedAt));
		} finally {
			this.isSaving.set(false);
		}
	}

	async deleteConversation(conversationId: string) {
		const user = this._requireUser();
		const { firestore, sdk } = await this._getFirestore();
		const messagesRef = sdk.collection(firestore, 'users', user.uid, 'agentChats', conversationId, 'messages');
		const snapshot = await sdk.getDocs(messagesRef);
		for (let index = 0; index < snapshot.docs.length; index += 450) {
			const batch = sdk.writeBatch(firestore);
			for (const entry of snapshot.docs.slice(index, index + 450)) batch.delete(entry.ref);
			await batch.commit();
		}
		await sdk.deleteDoc(sdk.doc(firestore, 'users', user.uid, 'agentChats', conversationId));
		this.conversations.update((items) => items.filter((item) => item.id !== conversationId));
		this.messages.set([]);
		if (this.activeConversationId() === conversationId) this.activeConversationId.set(null);
	}

	private _requireUser() {
		const user = this._auth.user();
		if (!user) throw new Error('Sign in to use the SceneSeek agent.');
		return user;
	}

	private async _getFirestore(): Promise<{ firestore: Firestore; sdk: FirestoreSdk }> {
		if (!isPlatformBrowser(this._platformId)) throw new Error('Agent chats are available in a browser.');
		if (!this._firestorePromise) {
			this._firestorePromise = (async () => {
				const [appSdk, sdk] = await Promise.all([import('firebase/app'), import('firebase/firestore')]);
				const app = appSdk.getApps()[0] ?? appSdk.initializeApp(environment.firebase);
				return { firestore: sdk.getFirestore(app), sdk };
			})();
		}
		try { return await this._firestorePromise; }
		catch (error) { this._firestorePromise = null; throw error; }
	}
}
