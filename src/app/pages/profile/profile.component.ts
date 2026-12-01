import { Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { LanguageService, TranslateDirective, TranslateService } from '@wawjs/ngx-translate';
import { ThemeService } from '@wawjs/ngx-ui';
import { environment } from '../../../environments/environment';
import { FirebaseAuthService } from '../../feature/firebase-auth/firebase-auth.service';

type ProfileTheme = 'light' | 'dark';
type PlanDialog = 'plans' | 'payment' | null;

@Component({
	selector: 'app-profile',
	imports: [RouterLink, TranslateDirective],
	templateUrl: './profile.component.html',
	styleUrl: './profile.component.scss',
})
export class ProfileComponent {
	private readonly _themeService = inject(ThemeService);
	private readonly _languageService = inject(LanguageService);
	private readonly _translateService = inject(TranslateService);
	private readonly _router = inject(Router);
	protected readonly auth = inject(FirebaseAuthService);
	protected translateText(text: string): string {
		return this._translateService.translate(text)();
	}
	protected readonly signOutMessage = signal('');
	protected readonly googleLinkBusy = signal(false);
	protected readonly accountDeleteOpen = signal(false);
	protected readonly accountDeletePassword = signal('');
	protected readonly accountDeleteConfirmed = signal(false);
	protected readonly accountDeleteBusy = signal(false);
	protected readonly accountDeleteError = signal('');
	protected readonly planDialog = signal<PlanDialog>(null);
	protected readonly currentPlan = signal<'free' | 'pro'>('free');
	protected readonly initials = computed(() => {
		const label = this.auth.user()?.displayName ?? this.auth.user()?.email ?? 'SceneSeek';
		return label.split(/[\s@._-]+/u).filter(Boolean).slice(0, 2).map((part) => part[0]?.toLocaleUpperCase('en')).join('') || 'SS';
	});

	protected readonly themeMode = computed<ProfileTheme>(() =>
		this._themeService.mode() === 'dark' ? 'dark' : 'light',
	);
	protected readonly languages = environment.languages;
	protected readonly currentLanguage = this._languageService.language;
	protected readonly languageLabel = computed(
		() => this.languages.find((language) => language.code === this.currentLanguage())?.nativeName ?? 'English',
	);

	protected setTheme(mode: ProfileTheme) {
		this._themeService.setMode(mode);
	}

	protected chooseFreePlan() {
		this.currentPlan.set('free');
		this.planDialog.set(null);
	}

	protected openPlanDialog() {
		this.planDialog.set('plans');
	}

	protected async setLanguage(language: string) {
		await this._translateService.setLanguage(language);
	}

	protected onLanguageChange(event: Event) {
		const language = (event.target as HTMLSelectElement).value;
		void this.setLanguage(language);
	}

	protected async signOut() {
		this.signOutMessage.set('');
		try {
			await this.auth.signOut();
			await this._router.navigateByUrl('/');
		} catch (error) {
			this.signOutMessage.set(error instanceof Error ? error.message : 'Could not sign out.');
		}
	}

	protected async connectGoogle() {
		if (this.googleLinkBusy()) return;
		this.googleLinkBusy.set(true);
		this.signOutMessage.set('');
		try {
			await this.auth.signInWithGoogle();
		} catch (error) {
			this.signOutMessage.set(error instanceof Error ? error.message : 'Could not connect Google. Please try again.');
		} finally {
			this.googleLinkBusy.set(false);
		}
	}

	protected openAccountDeleteDialog() {
		this.accountDeletePassword.set('');
		this.accountDeleteConfirmed.set(false);
		this.accountDeleteError.set('');
		this.accountDeleteOpen.set(true);
	}

	protected closeAccountDeleteDialog() {
		if (this.accountDeleteBusy()) return;
		this.accountDeleteOpen.set(false);
		this.accountDeletePassword.set('');
		this.accountDeleteConfirmed.set(false);
		this.accountDeleteError.set('');
	}

	protected async deleteAccount() {
		if (!this.accountDeleteConfirmed() || this.accountDeleteBusy()) return;
		this.accountDeleteBusy.set(true);
		this.accountDeleteError.set('');
		try {
			await this.auth.deleteAccount(this.accountDeletePassword());
			this.accountDeleteOpen.set(false);
			await this._router.navigateByUrl('/');
		} catch (error) {
			this.accountDeleteError.set(error instanceof Error ? error.message : 'Could not finish deleting the account. Please try again.');
		} finally {
			this.accountDeleteBusy.set(false);
		}
	}

	protected setAccountDeletePassword(event: Event) {
		this.accountDeletePassword.set((event.target as HTMLInputElement).value);
	}

	protected setAccountDeleteConfirmed(event: Event) {
		this.accountDeleteConfirmed.set((event.target as HTMLInputElement).checked);
	}
}
