const axios = require('axios');

class APIClient {
    constructor() {
        this.timeout = 0;
    }

    get baseURL() {
        return String(process.env.AI_API_URL || require('../config.json').api.ai)
            .replace(/\/+$/, '')
            .replace(/\/v1$/, '');
    }

    get apiKey() {
        return process.env.AI_API_KEY || require('../config.json').api.apiKey;
    }

    get model() {
        return process.env.AI_MODEL || require('../config.json').api.model || 'DiscordBot';
    }

    async getAIResponse(prompt, model, type = 'quick') {
        const effectiveModel = model || this.model;
        try {
            const url = `${this.baseURL}/v1/chat/completions`;
            
            const response = await axios.post(url, {
                model: effectiveModel,
                messages: [{ role: 'user', content: prompt }]
            }, {
                headers: {
                    'Authorization': `Bearer ${this.apiKey}`,
                    'Content-Type': 'application/json'
                },
                timeout: this.timeout
            });
            
            const aiResponse = response.data.choices?.[0]?.message?.content || response.data.response || response.data.text || response.data;
            
            if (aiResponse && typeof aiResponse === 'string') {
                return aiResponse;
            } else if (aiResponse) {
                return String(aiResponse);
            } else {
                throw new Error('Invalid response from AI API');
            }
        } catch (error) {
            // If model not found on router, retry once with the configured default model
            if (error.response?.status === 404 && effectiveModel !== this.model) {
                console.warn(`[AI] Model "${effectiveModel}" not found, retrying with configured model "${this.model}"`);
                return this.getAIResponse(prompt, this.model, type);
            }
            const url = `${this.baseURL}/v1/chat/completions`;
            const status = error.response?.status;
            const body = error.response?.data ? JSON.stringify(error.response.data).slice(0, 200) : 'no body';
            console.error(`AI API Error [${url}]: ${status} ${body || error.message}`);
            throw error;
        }
    }

    async textToSpeech(message, lang = 'en') {
        try {
            const url = `https://imggen-api.ankitgupta.com.np${config.api.tts}`;
            
            console.log(`[TTS API] Requesting: "${message.substring(0, 50)}..." (${lang})`);
            
            // First get the JSON response with URL
            const jsonResponse = await axios.get(url, {
                params: {
                    message: message,
                    lang: lang
                },
                timeout: this.timeout
            });
            
            console.log('[TTS API] JSON Response:', jsonResponse.data);
            
            if (!jsonResponse.data || !jsonResponse.data.url) {
                throw new Error('No audio URL in response');
            }
            
            // Then download the actual audio file from the URL
            const audioUrl = jsonResponse.data.url;
            console.log(`[TTS API] Downloading audio from: ${audioUrl}`);
            
            const audioResponse = await axios.get(audioUrl, {
                responseType: 'arraybuffer',
                timeout: this.timeout
            });
            
            console.log(`[TTS API] Audio downloaded: ${audioResponse.data.length} bytes`);
            
            return {
                buffer: audioResponse.data,
                contentType: audioResponse.headers['content-type'] || 'audio/ogg',
                url: audioUrl,
                json: jsonResponse.data
            };
            
        } catch (error) {
            console.error('TTS Error:', error.message);
            
            // Try Google TTS fallback
            try {
                console.log('[TTS] Trying Google TTS fallback...');
                const googleUrl = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(message)}&tl=${lang}&client=tw-ob&ttsspeed=1`;
                
                const googleResponse = await axios.get(googleUrl, {
                    responseType: 'arraybuffer',
                    headers: {
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                        'Referer': 'https://translate.google.com/'
                    },
                    timeout: 15000
                });
                
                console.log(`[Google TTS] Fallback audio: ${googleResponse.data.length} bytes`);
                
                return {
                    buffer: googleResponse.data,
                    contentType: 'audio/mpeg',
                    url: null,
                    json: { fallback: true }
                };
                
            } catch (googleError) {
                console.error('[Google TTS] Error:', googleError.message);
                throw new Error(`TTS failed: ${error.message} | Google fallback: ${googleError.message}`);
            }
        }
    }

    async generateImageCard(title, artist, thumbnail, duration) {
        try {
            const url = `https://imggen-api.ankitgupta.com.np${config.api.imageCard}`;
            
            const response = await axios.get(url, {
                params: {
                    title: title,
                    artist: artist,
                    thumbnail: thumbnail,
                    duration: duration,
                    returnType: 'image'
                },
                responseType: 'arraybuffer',
                timeout: this.timeout
            });
            
            return {
                buffer: response.data,
                contentType: response.headers['content-type']
            };
        } catch (error) {
            console.error('Image Card Error:', error.message);
            throw error;
        }
    }

    async getAvailableModels() {
        try {
            const url = `${this.baseURL}${config.api.modelsEndpoint}`;
            
            const response = await axios.get(url, {
                timeout: this.timeout
            });
            
            return response.data;
        } catch (error) {
            console.error('Models API Error:', error.message);
            throw error;
        }
    }
}

module.exports = new APIClient();