import 'package:cloud_functions/cloud_functions.dart';

class SocialDraftService {
  final FirebaseFunctions _functions =
      FirebaseFunctions.instanceFor(region: 'us-central1');

  Future<Map<String, dynamic>> manage(Map<String, dynamic> data) async {
    final response = await _functions.httpsCallable('manageSocialDrafts').call(data);
    return Map<String, dynamic>.from(response.data as Map);
  }

  Future<Map<String, dynamic>> generate(Map<String, dynamic> data) async {
    final response = await _functions.httpsCallable('generateSocialCaption').call(data);
    return Map<String, dynamic>.from(response.data as Map);
  }

  static String userMessage(Object error) {
    if (error is FirebaseFunctionsException) {
      switch (error.code) {
        case 'unauthenticated':
          return 'Please sign in again.';
        case 'permission-denied':
          return 'This account is not eligible for private Social Studio testing.';
        case 'resource-exhausted':
          return 'The pilot limit has been reached. Check your remaining attempts or delete an old draft if your workspace is full.';
        case 'aborted':
          return 'This draft has changed. Refresh your drafts and reopen it before saving again.';
        case 'invalid-argument':
          return 'Check the draft fields, character limits and hashtags.';
        case 'failed-precondition':
        case 'not-found':
        case 'unimplemented':
          return 'This feature is not available yet. Try again later.';
        case 'unavailable':
        case 'deadline-exceeded':
        case 'cancelled':
          return 'Unable to connect right now. Check your internet connection and try again.';
      }
    }
    return 'Something went wrong. Please try again.';
  }
}
