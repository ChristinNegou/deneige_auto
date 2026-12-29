import 'package:flutter/material.dart';
import '../../../../core/constants/app_routes.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../core/widgets/illustration_scene.dart';
import '../../../../l10n/app_localizations.dart';
import '../../domain/entities/user.dart';

class AccountTypeSelectionScreen extends StatelessWidget {
  const AccountTypeSelectionScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;

    const onColor = PromoGradients.onGradient;

    return Scaffold(
      backgroundColor: AppTheme.background,
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 12, 20, 8),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // Panneau d'accueil : degrade et illustrations 3D
              Expanded(
                child: Container(
                  decoration: BoxDecoration(
                    gradient: PromoGradients.linear(PromoGradients.night),
                    borderRadius: BorderRadius.circular(32),
                  ),
                  padding: const EdgeInsets.fromLTRB(22, 20, 22, 24),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          const SceneImage(PromoImages.snowflake, size: 26),
                          const SizedBox(width: 8),
                          Text(
                            l10n.appTitle,
                            style:
                                AppTheme.headlineSmall.copyWith(color: onColor),
                          ),
                        ],
                      ),
                      const Expanded(
                        child: Center(
                          child: AspectRatio(
                            aspectRatio: 1.2,
                            child: IllustrationScene(
                              main: PromoImages.snowman,
                              mainSize: 150,
                              accents: [
                                SceneAccent(PromoImages.automobile,
                                    alignment: Alignment(0.95, 0.9),
                                    size: 76,
                                    angle: -0.08),
                                SceneAccent(PromoImages.snowflake,
                                    alignment: Alignment(-0.9, -0.8),
                                    size: 46,
                                    angle: 0.2),
                              ],
                            ),
                          ),
                        ),
                      ),
                      Text(
                        l10n.accountType_welcome,
                        style: const TextStyle(
                          fontSize: 26,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -0.6,
                          height: 1.15,
                          color: onColor,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 16),

              // Carte Client
              _AccountTypeCard(
                title: l10n.accountType_client,
                subtitle: l10n.accountType_clientSubtitle,
                image: PromoImages.house,
                isClient: true,
                onTap: () {
                  Navigator.of(context).pushNamed(
                    AppRoutes.register,
                    arguments: UserRole.client,
                  );
                },
              ),

              const SizedBox(height: 12),

              // Carte Déneigeur
              _AccountTypeCard(
                title: l10n.accountType_snowWorker,
                subtitle: l10n.accountType_snowWorkerSubtitle,
                image: PromoImages.constructionWorker,
                isClient: false,
                onTap: () {
                  Navigator.of(context).pushNamed(
                    AppRoutes.register,
                    arguments: UserRole.snowWorker,
                  );
                },
              ),

              const SizedBox(height: 12),

              // Lien vers connexion
              Wrap(
                alignment: WrapAlignment.center,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  Text(
                    l10n.register_hasAccount,
                    style: TextStyle(color: AppTheme.textSecondary),
                  ),
                  TextButton(
                    onPressed: () {
                      Navigator.of(context).pushNamed(AppRoutes.login);
                    },
                    child: Text(l10n.login_submit),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _AccountTypeCard extends StatelessWidget {
  final String title;
  final String subtitle;
  final String image;
  final bool isClient;
  final VoidCallback onTap;

  const _AccountTypeCard({
    required this.title,
    required this.subtitle,
    required this.image,
    required this.isClient,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final tint = isClient ? AppTheme.primaryLight : AppTheme.accentLight;

    return GlassCard(
      onTap: onTap,
      padding: const EdgeInsets.all(18),
      child: Row(
        children: [
          Container(
            width: 64,
            height: 64,
            padding: const EdgeInsets.all(8),
            decoration: BoxDecoration(
              color: tint,
              borderRadius: BorderRadius.circular(AppTheme.radiusLG),
            ),
            child: SceneImage(image, size: 48),
          ),
          const SizedBox(width: 16),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, style: AppTheme.headlineMedium),
                const SizedBox(height: 4),
                Text(subtitle, style: AppTheme.bodySmall),
              ],
            ),
          ),
          const SizedBox(width: 8),
          Icon(Icons.arrow_forward_rounded, color: AppTheme.textPrimary),
        ],
      ),
    );
  }
}
