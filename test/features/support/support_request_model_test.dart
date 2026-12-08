import 'package:deneige_auto/features/support/data/models/support_request_model.dart';
import 'package:deneige_auto/features/support/domain/entities/support_request.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('reads the status and every support reply in full', () {
    final reply = 'Voici la marche à suivre. ' * 30;
    final request = SupportRequestModel.fromJson({
      'id': 's1',
      'subject': 'question',
      'message': 'Comment changer mon véhicule par défaut ?',
      'status': 'in_progress',
      'createdAt': '2026-12-07T15:00:00.000Z',
      'responses': [
        {'message': reply, 'sentAt': '2026-12-07T16:00:00.000Z'},
        {'message': ''},
      ],
    });

    expect(request.status, SupportStatus.inProgress);
    expect(request.responses, hasLength(1));
    expect(request.responses.single.message, reply);
    expect(request.responses.single.sentAt, isNotNull);
  });

  test('has no replies when the server sends none', () {
    final request = SupportRequestModel.fromJson(
        {'id': 's2', 'subject': 'bug', 'message': 'L’app plante.'});
    expect(request.responses, isEmpty);
  });
}
