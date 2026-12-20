import 'package:cloud_functions/cloud_functions.dart';

abstract interface class SocialImageGateway {
  Future<Map<String, dynamic>> read(Map<String, dynamic> data);
  Future<Map<String, dynamic>> generate(Map<String, dynamic> data);
}

class SocialImageService implements SocialImageGateway {
  final FirebaseFunctions _functions =
      FirebaseFunctions.instanceFor(region: 'us-central1');

  @override
  Future<Map<String, dynamic>> read(Map<String, dynamic> data) async {
    final response = await _functions.httpsCallable('getSocialImage').call(data);
    return Map<String, dynamic>.from(response.data as Map);
  }

  @override
  Future<Map<String, dynamic>> generate(Map<String, dynamic> data) async {
    final response = await _functions
        .httpsCallable('generateSocialImage',
            options: HttpsCallableOptions(timeout: const Duration(seconds: 190)))
        .call(data);
    return Map<String, dynamic>.from(response.data as Map);
  }

  static String failureMessage(Object? reason) {
    switch (reason) {
      case 'provider_configuration':
        return 'The image service is not configured correctly. Contact support.';
      case 'provider_limit':
        return 'The image service has reached its usage limit.';
      case 'provider_timeout':
      case 'request_expired':
        return 'Image generation took too long.';
      case 'invalid_image':
        return 'The generated image could not be saved. Try simpler visual details.';
      default:
        return 'AI could not generate this image.';
    }
  }
}
