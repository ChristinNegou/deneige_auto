import 'package:flutter/material.dart';

import '../../../../core/theme/app_theme.dart';
import '../../../../core/widgets/illustration_scene.dart';

/// Raccourci de l'accueil client : tuile en degrade avec une illustration
/// 3D, comme le carrousel au-dessus.
class ShortcutTile extends StatelessWidget {
  final String image;
  final List<Color> colors;
  final String label;
  final VoidCallback onTap;

  const ShortcutTile({
    super.key,
    required this.image,
    required this.colors,
    required this.label,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    const onColor = PromoGradients.onGradient;
    final radius = BorderRadius.circular(AppTheme.radiusLG + 4);
    return Semantics(
      button: true,
      label: label,
      excludeSemantics: true,
      child: Material(
        borderRadius: radius,
        clipBehavior: Clip.antiAlias,
        child: Ink(
          decoration: BoxDecoration(gradient: PromoGradients.linear(colors)),
          child: InkWell(
            onTap: onTap,
            child: SizedBox(
              height: 118,
              child: Stack(
                children: [
                  // Halo clair derriere l'illustration
                  Positioned(
                    top: -26,
                    right: -26,
                    child: Container(
                      width: 92,
                      height: 92,
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        color: onColor.withValues(alpha: 0.12),
                      ),
                    ),
                  ),
                  Positioned(
                    top: 8,
                    right: 6,
                    child: Transform.rotate(
                      angle: -0.08,
                      child: SceneImage(image, size: 58),
                    ),
                  ),
                  Positioned(
                    left: 12,
                    right: 8,
                    bottom: 12,
                    child: Text(
                      label,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 13,
                        height: 1.2,
                        fontWeight: FontWeight.w800,
                        color: onColor,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
