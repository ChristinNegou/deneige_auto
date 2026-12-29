import 'dart:async';

import 'package:flutter/material.dart';

import '../../../../core/theme/app_theme.dart';
import '../../../../core/widgets/illustration_scene.dart';

/// Texte et formes sur les degrades : blanc dans les deux themes.
const Color _onSlide = PromoGradients.onGradient;

/// Une diapositive du carrousel d'accueil : un degrade, une illustration
/// (avec une petite image d'accent) et un texte court sur ce que fait
/// l'application.
class PromoSlide {
  final String title;
  final String subtitle;
  final String image;
  final String? accentImage;
  final List<Color> colors;

  const PromoSlide({
    required this.title,
    required this.subtitle,
    required this.image,
    this.accentImage,
    required this.colors,
  });
}

/// Carrousel de l'accueil client : les diapositives defilent seules, en
/// boucle, et s'arretent tant que le client fait glisser le carrousel.
class PromoCarousel extends StatefulWidget {
  final List<PromoSlide> slides;

  /// Libelle du bouton de chaque diapositive.
  final String ctaLabel;
  final VoidCallback onCta;

  /// Affiche en haut de la premiere diapositive (la meteo, par exemple).
  final Widget? firstSlideHeader;

  final Duration interval;

  const PromoCarousel({
    super.key,
    required this.slides,
    required this.ctaLabel,
    required this.onCta,
    this.firstSlideHeader,
    this.interval = const Duration(seconds: 5),
  });

  @override
  State<PromoCarousel> createState() => _PromoCarouselState();
}

class _PromoCarouselState extends State<PromoCarousel> {
  // Depart au milieu d'une tres longue liste : la boucle va dans les deux sens.
  static const int _loopOffset = 1000;

  late final PageController _controller;
  Timer? _timer;
  int _page = 0;
  bool _dragging = false;

  int get _count => widget.slides.length;

  @override
  void initState() {
    super.initState();
    _page = _loopOffset * _count;
    _controller = PageController(initialPage: _page);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _restartTimer();
  }

  @override
  void dispose() {
    _timer?.cancel();
    _controller.dispose();
    super.dispose();
  }

  void _restartTimer() {
    _timer?.cancel();
    // Animations reduites (accessibilite) : pas de defilement automatique
    if (_count < 2 || MediaQuery.of(context).disableAnimations) return;
    _timer = Timer.periodic(widget.interval, (_) {
      if (!mounted || _dragging || !_controller.hasClients) return;
      _controller.nextPage(
        duration: const Duration(milliseconds: 600),
        curve: Curves.easeInOutCubic,
      );
    });
  }

  bool _onScroll(ScrollNotification notification) {
    if (notification is ScrollStartNotification &&
        notification.dragDetails != null) {
      _dragging = true;
    } else if (notification is ScrollEndNotification && _dragging) {
      _dragging = false;
      _restartTimer();
    }
    return false;
  }

  @override
  Widget build(BuildContext context) {
    if (_count == 0) return const SizedBox.shrink();
    final active = _page % _count;

    return Column(
      children: [
        SizedBox(
          height: 232,
          child: NotificationListener<ScrollNotification>(
            onNotification: _onScroll,
            child: PageView.builder(
              controller: _controller,
              onPageChanged: (page) => setState(() => _page = page),
              itemBuilder: (context, index) {
                final slideIndex = index % _count;
                return AnimatedBuilder(
                  animation: _controller,
                  builder: (context, child) {
                    // Decalage de la page par rapport au centre (-1..1)
                    double offset = 0;
                    if (_controller.hasClients &&
                        _controller.position.haveDimensions) {
                      offset = (_controller.page ?? index.toDouble()) - index;
                    }
                    return _SlideCard(
                      slide: widget.slides[slideIndex],
                      offset: offset.clamp(-1.0, 1.0),
                      header: slideIndex == 0 ? widget.firstSlideHeader : null,
                      ctaLabel: widget.ctaLabel,
                      onCta: widget.onCta,
                    );
                  },
                );
              },
            ),
          ),
        ),
        const SizedBox(height: 12),
        Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            for (int i = 0; i < _count; i++)
              AnimatedContainer(
                duration: const Duration(milliseconds: 300),
                curve: Curves.easeOut,
                margin: const EdgeInsets.symmetric(horizontal: 3),
                width: i == active ? 22 : 7,
                height: 7,
                decoration: BoxDecoration(
                  color: i == active
                      ? AppTheme.primary
                      : AppTheme.primary.withValues(alpha: 0.18),
                  borderRadius: BorderRadius.circular(AppTheme.radiusFull),
                ),
              ),
          ],
        ),
      ],
    );
  }
}

class _SlideCard extends StatelessWidget {
  final PromoSlide slide;
  final double offset;
  final Widget? header;
  final String ctaLabel;
  final VoidCallback onCta;

  const _SlideCard({
    required this.slide,
    required this.offset,
    required this.header,
    required this.ctaLabel,
    required this.onCta,
  });

  @override
  Widget build(BuildContext context) {
    const onColor = _onSlide;

    return Padding(
      // Petit espace entre les cartes pendant le glissement
      padding: const EdgeInsets.symmetric(horizontal: 2),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(AppTheme.radiusXL),
        child: DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: slide.colors,
            ),
          ),
          child: Stack(
            children: [
              // Formes douces en arriere-plan
              Positioned(
                top: -60,
                right: -40,
                child: _Blob(size: 200, opacity: 0.10),
              ),
              Positioned(
                bottom: -70,
                left: -50,
                child: _Blob(size: 170, opacity: 0.07),
              ),
              // Halo derriere l'illustration
              Positioned(
                right: 4 + offset * 60,
                bottom: 14,
                child: _Blob(size: 140, opacity: 0.14),
              ),
              // Illustrations, decalees pendant le glissement : l'accent
              // bouge plus vite que l'image principale (profondeur)
              Positioned(
                right: 12 + offset * 60,
                bottom: 22,
                child: Opacity(
                  opacity: (1 - offset.abs() * 0.6).clamp(0.0, 1.0),
                  child: Transform.rotate(
                    angle: -0.08,
                    child: _illustration(slide.image, 124),
                  ),
                ),
              ),
              if (slide.accentImage != null)
                Positioned(
                  right: 16 + offset * 110,
                  top: 16,
                  child: Opacity(
                    opacity: (1 - offset.abs() * 0.8).clamp(0.0, 1.0),
                    child: Transform.rotate(
                      angle: 0.18,
                      child: _illustration(slide.accentImage!, 56),
                    ),
                  ),
                ),
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 18, 20, 18),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    if (header != null) ...[
                      header!,
                      const SizedBox(height: 10),
                    ],
                    const Spacer(),
                    FractionallySizedBox(
                      widthFactor: 0.62,
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            slide.title,
                            maxLines: 3,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 20,
                              height: 1.2,
                              fontWeight: FontWeight.w800,
                              letterSpacing: -0.4,
                              color: onColor,
                            ),
                          ),
                          const SizedBox(height: 6),
                          Text(
                            slide.subtitle,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 13,
                              height: 1.3,
                              fontWeight: FontWeight.w500,
                              color: onColor.withValues(alpha: 0.82),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 14),
                    Material(
                      color: onColor,
                      borderRadius: BorderRadius.circular(AppTheme.radiusFull),
                      child: InkWell(
                        onTap: onCta,
                        borderRadius:
                            BorderRadius.circular(AppTheme.radiusFull),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(
                              horizontal: 16, vertical: 9),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Flexible(
                                child: Text(
                                  ctaLabel,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(
                                    fontSize: 13,
                                    fontWeight: FontWeight.w700,
                                    color: slide.colors.first,
                                  ),
                                ),
                              ),
                              const SizedBox(width: 6),
                              Icon(
                                Icons.arrow_forward_rounded,
                                size: 16,
                                color: slide.colors.first,
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

Widget _illustration(String asset, double size) {
  return Image.asset(
    asset,
    width: size,
    height: size,
    fit: BoxFit.contain,
    filterQuality: FilterQuality.medium,
    excludeFromSemantics: true,
  );
}

class _Blob extends StatelessWidget {
  final double size;
  final double opacity;

  const _Blob({required this.size, required this.opacity});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: _onSlide.withValues(alpha: opacity),
      ),
    );
  }
}
