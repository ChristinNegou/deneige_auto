import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import '../../../../core/constants/app_routes.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../core/widgets/illustration_scene.dart';
import '../../../../l10n/app_localizations.dart';
import '../bloc/auth_bloc.dart';
import '../bloc/auth_state.dart';

class OnboardingScreen extends StatefulWidget {
  const OnboardingScreen({super.key});

  @override
  State<OnboardingScreen> createState() => _OnboardingScreenState();
}

class _OnboardingScreenState extends State<OnboardingScreen> {
  final PageController _pageController = PageController();
  int _currentPage = 0;
  bool _isCheckingAuth = true;

  List<OnboardingContent> _getPages(AppLocalizations l10n) {
    return [
      OnboardingContent(
        title: l10n.onboarding_title1,
        description: l10n.onboarding_desc1,
        image: PromoImages.automobile,
        accents: const [
          SceneAccent(PromoImages.snowman,
              alignment: Alignment(-0.95, -0.85), size: 84, angle: -0.12),
          SceneAccent(PromoImages.snowflake,
              alignment: Alignment(0.9, -0.95), size: 60, angle: 0.2),
        ],
        colors: PromoGradients.night,
      ),
      OnboardingContent(
        title: l10n.onboarding_title2,
        description: l10n.onboarding_desc2,
        image: PromoImages.calendar,
        accents: const [
          SceneAccent(PromoImages.alarmClock,
              alignment: Alignment(-0.95, 0.85), size: 84, angle: -0.15),
          SceneAccent(PromoImages.checkMark,
              alignment: Alignment(0.92, -0.9), size: 64, angle: 0.15),
        ],
        colors: PromoGradients.teal,
      ),
      OnboardingContent(
        title: l10n.onboarding_title3,
        description: l10n.onboarding_desc3,
        image: PromoImages.worldMap,
        accents: const [
          SceneAccent(PromoImages.pushpin,
              alignment: Alignment(0.2, -0.75), size: 80, angle: 0.1),
          SceneAccent(PromoImages.bell,
              alignment: Alignment(-0.95, 0.85), size: 70, angle: -0.2),
        ],
        colors: PromoGradients.violet,
      ),
      OnboardingContent(
        title: l10n.onboarding_title4,
        description: l10n.onboarding_desc4,
        image: PromoImages.creditCard,
        accents: const [
          SceneAccent(PromoImages.locked,
              alignment: Alignment(0.9, -0.9), size: 74, angle: 0.15),
          SceneAccent(PromoImages.shield,
              alignment: Alignment(-0.92, 0.85), size: 74, angle: -0.12),
        ],
        colors: PromoGradients.ember,
      ),
    ];
  }

  @override
  void initState() {
    super.initState();
    // Vérifier l'état d'auth après le premier frame
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _checkAuthState();
    });
  }

  void _checkAuthState() {
    final authState = context.read<AuthBloc>().state;

    // Si déjà authentifié, ne rien faire - la navigation est gérée par deneigeauto_app.dart
    if (authState is AuthAuthenticated) {
      return;
    }

    // Si l'état est final (non authentifié ou erreur), afficher l'onboarding
    if (authState is AuthUnauthenticated || authState is AuthError) {
      if (mounted) {
        setState(() {
          _isCheckingAuth = false;
        });
      }
      return;
    }

    // Si l'état est initial ou loading, attendre la fin de la vérification
    // Le BlocListener ci-dessous gérera le changement d'état
  }

  @override
  void dispose() {
    _pageController.dispose();
    super.dispose();
  }

  void _onPageChanged(int page) {
    setState(() {
      _currentPage = page;
    });
  }

  void _nextPage(List<OnboardingContent> pages) {
    if (_currentPage < pages.length - 1) {
      _pageController.nextPage(
        duration: const Duration(milliseconds: 300),
        curve: Curves.easeInOut,
      );
    } else {
      _goToAccountTypeSelection();
    }
  }

  void _skipOnboarding() {
    _goToAccountTypeSelection();
  }

  void _goToAccountTypeSelection() {
    Navigator.of(context).pushReplacementNamed(AppRoutes.accountType);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    final pages = _getPages(l10n);

    return BlocListener<AuthBloc, AuthState>(
      listener: (context, state) {
        // Si l'état change vers non-authentifié ou erreur, afficher l'onboarding
        if ((state is AuthUnauthenticated || state is AuthError) && mounted) {
          setState(() {
            _isCheckingAuth = false;
          });
        }
        // Si authentifié, la navigation est gérée par deneigeauto_app.dart
      },
      child: _isCheckingAuth
          ? _buildLoadingScreen()
          : _buildOnboardingContent(l10n, pages),
    );
  }

  Widget _buildLoadingScreen() {
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Scaffold(
        body: DecoratedBox(
          decoration: BoxDecoration(
            gradient: PromoGradients.linear(PromoGradients.night),
          ),
          child: const Center(
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                SizedBox(
                  width: 180,
                  height: 180,
                  child: IllustrationScene(
                    main: PromoImages.snowflake,
                    mainSize: 110,
                  ),
                ),
                SizedBox(height: 24),
                SizedBox(
                  width: 28,
                  height: 28,
                  child: CircularProgressIndicator(
                    color: PromoGradients.onGradient,
                    strokeWidth: 3,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  /// Degrade affiche : melange des deux pages voisines pendant le glissement.
  List<Color> _currentColors(List<OnboardingContent> pages) {
    double page = _currentPage.toDouble();
    if (_pageController.hasClients && _pageController.position.haveDimensions) {
      page = _pageController.page ?? page;
    }
    page = page.clamp(0, pages.length - 1).toDouble();
    final from = page.floor();
    final to = math.min(from + 1, pages.length - 1);
    return PromoGradients.lerp(
        pages[from].colors, pages[to].colors, page - from);
  }

  Widget _buildOnboardingContent(
      AppLocalizations l10n, List<OnboardingContent> pages) {
    final isLast = _currentPage == pages.length - 1;
    const onColor = PromoGradients.onGradient;

    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Scaffold(
        body: AnimatedBuilder(
          animation: _pageController,
          builder: (context, child) {
            final colors = _currentColors(pages);
            return DecoratedBox(
              decoration:
                  BoxDecoration(gradient: PromoGradients.linear(colors)),
              child: SafeArea(
                child: Column(
                  children: [
                    // Progression et bouton Passer
                    Padding(
                      padding: const EdgeInsets.fromLTRB(24, 8, 8, 0),
                      child: Row(
                        children: [
                          ...List.generate(
                            pages.length,
                            (index) => _buildPageIndicator(index, pages),
                          ),
                          const Spacer(),
                          AnimatedOpacity(
                            duration: const Duration(milliseconds: 200),
                            opacity: isLast ? 0 : 1,
                            child: TextButton(
                              onPressed: isLast ? null : _skipOnboarding,
                              style: TextButton.styleFrom(
                                foregroundColor:
                                    onColor.withValues(alpha: 0.85),
                              ),
                              child: Text(l10n.common_skip),
                            ),
                          ),
                        ],
                      ),
                    ),
                    Expanded(child: child!),
                    // Suivant, puis Commencer : bouton blanc, texte de la
                    // couleur de la page
                    Padding(
                      padding: const EdgeInsets.fromLTRB(24, 8, 24, 24),
                      child: SizedBox(
                        width: double.infinity,
                        height: 56,
                        child: FilledButton(
                          onPressed: () => _nextPage(pages),
                          style: FilledButton.styleFrom(
                            backgroundColor: onColor,
                            foregroundColor: colors.first,
                            shape: RoundedRectangleBorder(
                              borderRadius:
                                  BorderRadius.circular(AppTheme.radiusFull),
                            ),
                            textStyle: const TextStyle(
                              fontSize: 16,
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                          child: Row(
                            mainAxisAlignment: MainAxisAlignment.center,
                            children: [
                              Text(isLast
                                  ? l10n.onboarding_start
                                  : l10n.common_next),
                              const SizedBox(width: 8),
                              const Icon(Icons.arrow_forward_rounded, size: 20),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            );
          },
          child: PageView.builder(
            controller: _pageController,
            onPageChanged: _onPageChanged,
            itemCount: pages.length,
            itemBuilder: (context, index) => _buildPage(pages[index]),
          ),
        ),
      ),
    );
  }

  /// Une etape : la scene d'illustrations 3D, puis titre et texte en blanc.
  Widget _buildPage(OnboardingContent content) {
    const onColor = PromoGradients.onGradient;
    return Padding(
      padding: const EdgeInsets.fromLTRB(28, 8, 28, 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            child: Center(
              child: AspectRatio(
                aspectRatio: 1,
                child: IllustrationScene(
                  main: content.image,
                  mainSize: 190,
                  accents: content.accents,
                ),
              ),
            ),
          ),
          const SizedBox(height: 24),
          Text(
            content.title,
            style: const TextStyle(
              fontSize: 30,
              fontWeight: FontWeight.w800,
              letterSpacing: -0.8,
              height: 1.15,
              color: onColor,
            ),
          ),
          const SizedBox(height: 12),
          Text(
            content.description,
            style: AppTheme.bodyLarge
                .copyWith(color: onColor.withValues(alpha: 0.82)),
          ),
          const SizedBox(height: 16),
        ],
      ),
    );
  }

  Widget _buildPageIndicator(int index, List<OnboardingContent> pages) {
    final isActive = _currentPage == index;
    return AnimatedContainer(
      duration: const Duration(milliseconds: 300),
      curve: Curves.easeOutCubic,
      margin: const EdgeInsets.only(right: 6),
      height: 6,
      width: isActive ? 24 : 6,
      decoration: BoxDecoration(
        color: PromoGradients.onGradient.withValues(alpha: isActive ? 1 : 0.35),
        borderRadius: BorderRadius.circular(AppTheme.radiusFull),
      ),
    );
  }
}

// Modèle pour le contenu de l'onboarding
class OnboardingContent {
  final String title;
  final String description;
  final String image;
  final List<SceneAccent> accents;
  final List<Color> colors;

  OnboardingContent({
    required this.title,
    required this.description,
    required this.image,
    this.accents = const [],
    required this.colors,
  });
}
