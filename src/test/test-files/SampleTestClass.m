classdef SampleTestClass < matlab.unittest.TestCase
    methods (Test)
        function testPassing(testCase)
            testCase.verifyEqual(1+1, 2);
        end

        % src/test/integration/testExplorer.test.ts expects the verifyEqual below on line 10
        % (FAILING_LINE). Update FAILING_LINE there if lines in this file move.
        function testFailing(testCase)
            testCase.verifyEqual(1+1, 3);
        end

        function testIncomplete(testCase)
            testCase.assumeTrue(false);
        end
    end
end
