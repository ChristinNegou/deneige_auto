import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'illustration_scene.dart';

/// Barre du haut des pages, dans le style des ecrans illustres : degrade,
/// coins arrondis en bas, titre en blanc et illustration 3D a droite.
/// S'utilise a la place d'un [AppBar] (`appBar: GradientAppBar(...)`).
///
/// Quand le contenu de la page defile vers le bas, l'en-tete se retrecit en
/// une barre fine (retour, titre court, actions) pour laisser plus de place ;
/// il reprend sa taille quand on revient en haut.
class GradientAppBar extends StatefulWidget implements PreferredSizeWidget {
  final String? title;

  /// Titre personnalise, a la place de [title].
  final Widget? titleWidget;
  final String? subtitle;

  /// Illustration 3D (voir [PromoImages]).
  final String? image;
  final List<Color> colors;
  final List<Widget>? actions;
  final Widget? leading;
  final bool automaticallyImplyLeading;

  /// Onglets, sous le titre (TabBar), affiches en blanc.
  final PreferredSizeWidget? bottom;

  /// En-tete d'un onglet (sans barre de boutons) : se place en haut d'une
  /// liste, sous la barre d'etat, au lieu d'etre l'appBar d'un Scaffold.
  /// Il defile avec la liste, donc ne se retrecit pas.
  final bool compact;

  /// Hauteur de la zone titre + illustration.
  static const double _headingHeight = 64;
  static const double _toolbarHeight = 48;

  const GradientAppBar({
    super.key,
    this.title,
    this.titleWidget,
    this.subtitle,
    this.image,
    this.colors = PromoGradients.night,
    this.actions,
    this.leading,
    this.automaticallyImplyLeading = true,
    this.bottom,
    this.compact = false,
  });

  /// Hauteur de la zone titre (avec sa marge du bas), celle qui disparait
  /// quand l'en-tete est retreci.
  double get _headingBlockHeight =>
      _headingHeight + (subtitle != null ? 18 : 0) + 14;

  @override
  Size get preferredSize => Size.fromHeight(
        _toolbarHeight +
            _headingBlockHeight +
            (bottom?.preferredSize.height ?? 0),
      );

  @override
  State<GradientAppBar> createState() => _GradientAppBarState();
}

class _GradientAppBarState extends State<GradientAppBar>
    with SingleTickerProviderStateMixin {
  /// Defilement a partir duquel l'en-tete se retrecit.
  static const double _collapseAt = 16;

  /// En dessous, on est revenu en haut : l'en-tete reprend sa taille.
  static const double _expandAt = 8;

  late final AnimationController _collapse = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 220),
  );
  ScrollNotificationObserverState? _observer;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _observer?.removeListener(_onScroll);
    _observer =
        widget.compact ? null : ScrollNotificationObserver.maybeOf(context);
    _observer?.addListener(_onScroll);
  }

  @override
  void dispose() {
    _observer?.removeListener(_onScroll);
    _collapse.dispose();
    super.dispose();
  }

  bool get _collapsed =>
      _collapse.status == AnimationStatus.forward ||
      _collapse.status == AnimationStatus.completed;

  void _onScroll(ScrollNotification notification) {
    // Seulement le defilement vertical du contenu (pas les onglets ni les
    // carrousels horizontaux)
    if (notification.metrics.axis != Axis.vertical) return;

    final pixels = notification.metrics.pixels;
    if (notification is OverscrollNotification) {
      // On tire vers le bas alors qu'on est deja en haut
      if (notification.overscroll < 0) _setCollapsed(false);
      return;
    }
    if (notification is! ScrollUpdateNotification) return;

    if (_collapsed) {
      if (pixels <= _expandAt) _setCollapsed(false);
    } else if (pixels > _collapseAt) {
      // Ne pas retrecir si le contenu est a peine plus long que l'ecran :
      // la place gagnee le ferait remonter en haut et l'en-tete clignoterait
      final room =
          notification.metrics.maxScrollExtent - widget._headingBlockHeight;
      if (room > _collapseAt * 3) _setCollapsed(true);
    }
  }

  void _setCollapsed(bool value) {
    if (value == _collapsed) return;
    final reduceMotion = MediaQuery.of(context).disableAnimations;
    if (reduceMotion) {
      _collapse.value = value ? 1 : 0;
    } else if (value) {
      _collapse.forward();
    } else {
      _collapse.reverse();
    }
  }

  @override
  Widget build(BuildContext context) {
    const onColor = PromoGradients.onGradient;
    final topInset = MediaQuery.of(context).padding.top;
    final canPop = Navigator.of(context).canPop();

    Widget? lead = widget.leading;
    if (lead == null && widget.automaticallyImplyLeading && canPop) {
      lead = const BackButton();
    }

    final theme = Theme.of(context);
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Theme(
        // Boutons, icones et onglets en blanc sur le degrade
        data: theme.copyWith(
          iconTheme: const IconThemeData(color: onColor),
          iconButtonTheme: IconButtonThemeData(
            style: IconButton.styleFrom(foregroundColor: onColor),
          ),
          textButtonTheme: TextButtonThemeData(
            style: TextButton.styleFrom(foregroundColor: onColor),
          ),
          tabBarTheme: theme.tabBarTheme.copyWith(
            labelColor: onColor,
            unselectedLabelColor: onColor.withValues(alpha: 0.65),
            indicatorColor: onColor,
            dividerColor: Colors.transparent,
            indicator: const UnderlineTabIndicator(
              borderSide: BorderSide(color: onColor, width: 3),
              borderRadius: BorderRadius.all(Radius.circular(3)),
            ),
          ),
        ),
        child: IconTheme(
          data: const IconThemeData(color: onColor),
          child: AnimatedBuilder(
            animation: _collapse,
            builder: (context, _) {
              final t = Curves.easeOut.transform(_collapse.value);
              return Container(
                decoration: BoxDecoration(
                  gradient: PromoGradients.linear(widget.colors),
                  borderRadius: BorderRadius.vertical(
                    bottom: Radius.circular(28 - 8 * t),
                  ),
                ),
                clipBehavior: Clip.antiAlias,
                child: Stack(
                  children: [
                    // Forme douce en arriere-plan
                    Positioned(
                      top: -60,
                      right: -40,
                      child: Container(
                        width: 190,
                        height: 190,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          color: onColor.withValues(alpha: 0.08),
                        ),
                      ),
                    ),
                    Padding(
                      padding: EdgeInsets.only(top: topInset),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          if (widget.compact)
                            const SizedBox(height: 16)
                          else
                            _toolbar(lead, t),
                          // Grand titre + illustration : se replie au
                          // defilement
                          ClipRect(
                            child: Align(
                              alignment: Alignment.topCenter,
                              heightFactor: 1 - t,
                              child: Opacity(
                                opacity: 1 - t,
                                child: _headingRow(),
                              ),
                            ),
                          ),
                          if (widget.bottom != null) widget.bottom!,
                        ],
                      ),
                    ),
                  ],
                ),
              );
            },
          ),
        ),
      ),
    );
  }

  /// Retour, titre court (visible une fois retreci) et actions.
  Widget _toolbar(Widget? lead, double t) {
    return SizedBox(
      height: GradientAppBar._toolbarHeight,
      child: Row(
        children: [
          if (lead != null)
            Padding(padding: const EdgeInsets.only(left: 4), child: lead)
          else
            const SizedBox(width: 16),
          Expanded(
            child: t == 0
                ? const SizedBox.shrink()
                : Opacity(
                    opacity: t,
                    child: Padding(
                      padding: const EdgeInsets.only(left: 4),
                      child: DefaultTextStyle.merge(
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          fontSize: 17,
                          fontWeight: FontWeight.w700,
                          color: PromoGradients.onGradient,
                        ),
                        child: widget.titleWidget ?? Text(widget.title ?? ''),
                      ),
                    ),
                  ),
          ),
          ...?widget.actions,
          const SizedBox(width: 4),
        ],
      ),
    );
  }

  Widget _headingRow() {
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 0, 16, 14),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          Expanded(child: _heading()),
          if (widget.image != null) ...[
            const SizedBox(width: 12),
            Transform.rotate(
              angle: -0.08,
              child: SceneImage(widget.image!, size: 60),
            ),
          ],
        ],
      ),
    );
  }

  Widget _heading() {
    const onColor = PromoGradients.onGradient;
    final subtitle = widget.subtitle;
    return SizedBox(
      height: GradientAppBar._headingHeight + (subtitle != null ? 18 : 0) - 4,
      child: Column(
        mainAxisAlignment: MainAxisAlignment.end,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // merge : garde la police du theme (Manrope)
          DefaultTextStyle.merge(
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(
              fontSize: 22,
              height: 1.15,
              fontWeight: FontWeight.w800,
              letterSpacing: -0.4,
              color: onColor,
            ),
            child: widget.titleWidget ?? Text(widget.title ?? ''),
          ),
          if (subtitle != null) ...[
            const SizedBox(height: 3),
            Text(
              subtitle,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 13,
                fontWeight: FontWeight.w500,
                color: onColor.withValues(alpha: 0.82),
              ),
            ),
          ],
        ],
      ),
    );
  }
}
