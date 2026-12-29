import 'package:flutter/material.dart';

import '../../../../core/widgets/illustration_scene.dart';

/// En-tete en degrade des ecrans de connexion et d'inscription : une barre
/// (retour, libelle, element a droite), un contenu libre, puis un element
/// en bas (barre de progression). Coins arrondis en bas, sous la barre
/// d'etat.
class AuthGradientHeader extends StatelessWidget {
  final List<Color> colors;
  final VoidCallback? onBack;
  final String? barLabel;
  final Widget? barTrailing;
  final Widget child;
  final Widget? bottom;

  const AuthGradientHeader({
    super.key,
    required this.colors,
    required this.child,
    this.onBack,
    this.barLabel,
    this.barTrailing,
    this.bottom,
  });

  @override
  Widget build(BuildContext context) {
    const onColor = PromoGradients.onGradient;
    final topInset = MediaQuery.of(context).padding.top;

    return Container(
      decoration: BoxDecoration(
        gradient: PromoGradients.linear(colors),
        borderRadius: const BorderRadius.vertical(bottom: Radius.circular(32)),
      ),
      clipBehavior: Clip.antiAlias,
      child: Stack(
        children: [
          // Formes douces en arriere-plan
          Positioned(
            top: -70,
            right: -50,
            child: _blob(220, 0.08),
          ),
          Positioned(
            bottom: -60,
            left: -40,
            child: _blob(150, 0.06),
          ),
          Padding(
            padding: EdgeInsets.fromLTRB(8, topInset + 4, 8, 20),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              mainAxisSize: MainAxisSize.min,
              children: [
                SizedBox(
                  height: 48,
                  child: Row(
                    children: [
                      if (onBack != null)
                        IconButton(
                          onPressed: onBack,
                          color: onColor,
                          tooltip: MaterialLocalizations.of(context)
                              .backButtonTooltip,
                          icon: const Icon(Icons.arrow_back_rounded),
                        )
                      else
                        const SizedBox(width: 12),
                      if (barLabel != null)
                        Expanded(
                          child: Text(
                            barLabel!,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 14,
                              fontWeight: FontWeight.w700,
                              color: onColor.withValues(alpha: 0.9),
                            ),
                          ),
                        )
                      else
                        const Spacer(),
                      if (barTrailing != null)
                        Padding(
                          padding: const EdgeInsets.only(right: 12),
                          child: barTrailing,
                        ),
                    ],
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: child,
                ),
                if (bottom != null) ...[
                  const SizedBox(height: 16),
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    child: bottom,
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _blob(double size, double opacity) => Container(
        width: size,
        height: size,
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          color: PromoGradients.onGradient.withValues(alpha: opacity),
        ),
      );
}

/// Titre et sous-titre blancs a gauche, illustration 3D a droite.
class AuthHeaderHeading extends StatelessWidget {
  final String title;
  final String? subtitle;
  final String image;
  final double imageSize;

  const AuthHeaderHeading({
    super.key,
    required this.title,
    required this.image,
    this.subtitle,
    this.imageSize = 76,
  });

  @override
  Widget build(BuildContext context) {
    const onColor = PromoGradients.onGradient;
    return Row(
      crossAxisAlignment: CrossAxisAlignment.center,
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                title,
                style: const TextStyle(
                  fontSize: 24,
                  height: 1.15,
                  fontWeight: FontWeight.w800,
                  letterSpacing: -0.5,
                  color: onColor,
                ),
              ),
              if (subtitle != null) ...[
                const SizedBox(height: 6),
                Text(
                  subtitle!,
                  style: TextStyle(
                    fontSize: 14,
                    height: 1.35,
                    fontWeight: FontWeight.w500,
                    color: onColor.withValues(alpha: 0.82),
                  ),
                ),
              ],
            ],
          ),
        ),
        const SizedBox(width: 12),
        AnimatedSwitcher(
          duration: const Duration(milliseconds: 250),
          transitionBuilder: (child, animation) => ScaleTransition(
            scale: animation,
            child: FadeTransition(opacity: animation, child: child),
          ),
          child: Transform.rotate(
            key: ValueKey(image),
            angle: -0.08,
            child: SceneImage(image, size: imageSize),
          ),
        ),
      ],
    );
  }
}
